// Connects worktree lifecycle and link state Orca already learns to the WorkArea lease ledger.
// Orca never deletes a worktree for a lease; the Capacity & Cost Steward's reclaim does that.
import type { RuntimeWorktreeLifecycleEvent } from '../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { workareaLedgerPath, type WorkareaLinks } from './workarea-ledger'
import {
  WorkareaLeaseRecorder,
  warnWorkarea,
  type WorkareaClaimContext,
  type WorkareaClaimFacts,
  type WorkareaLinkMatch
} from './workarea-lease-recorder'

/** The metadata a claim reads its purpose and links from. */
export type WorkareaMetaView = Partial<
  Pick<
    WorktreeMeta,
    | 'comment'
    | 'displayName'
    | 'linkedLinearIssue'
    | 'linkedWorkItem'
    | 'linkedItems'
    | 'automationProvenance'
    | 'createdWithAgent'
  >
>

type WorkareaStore = {
  getWorktreeMeta(worktreeId: string): WorkareaMetaView | undefined
  getRepos(): readonly { id: string; path: string }[]
}

type WorkareaRuntime = {
  onWorktreeLifecycle(listener: (event: RuntimeWorktreeLifecycleEvent) => void): () => void
  listManagedWorktrees(
    repoSelector?: string,
    limit?: number
  ): Promise<{ worktrees: readonly { path: string; branch: string; isMainWorktree?: boolean }[] }>
}

let installed: {
  recorder: WorkareaLeaseRecorder
  runtime: WorkareaRuntime
  store: WorkareaStore
} | null = null
// One release attempt per merged/closed review per process; the provider is re-read on every poll.
const settledReviews = new Set<string>()

/** Desktop and headless serve: this host's worktrees are the ledger's local work areas. */
export function wireWorkareaLedger(
  store: WorkareaStore,
  runtime: WorkareaRuntime,
  env: NodeJS.ProcessEnv = process.env
): () => void {
  if (/^(0|off|false|disabled)$/i.test(env.ORCA_WORKAREA_LEDGER?.trim() ?? '')) {
    return () => {}
  }
  const recorder = new WorkareaLeaseRecorder({
    file: () => workareaLedgerPath(env),
    claimFacts: (event) =>
      workareaClaimFactsFromMeta(store.getWorktreeMeta(event.worktreeId), event.branch)
  })
  installed = { recorder, runtime, store }
  const unsubscribe = runtime.onWorktreeLifecycle((event) => void recorder.worktreeLifecycle(event))
  return () => {
    unsubscribe()
    installed = null
  }
}

/** Desktop IPC creates and removes, which do not pass through the runtime's lifecycle events. */
export function recordWorkareaWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void {
  void installed?.recorder.worktreeLifecycle(event)
}

export function noteWorkareaClaimContext(worktreeId: string, context: WorkareaClaimContext): void {
  installed?.recorder.noteClaimContext(worktreeId, context)
}

/** A provider answered for a branch; a merged or closed review releases the leases it covers. */
export function noteWorkareaHostedReview(
  identity: { repoPath: string; executionHostId: ExecutionHostId; branch: string },
  review: Pick<HostedReviewInfo, 'state' | 'url'> | null
): void {
  const current = installed
  if (!current || !review || (review.state !== 'merged' && review.state !== 'closed')) {
    return
  }
  if (identity.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  const key = [identity.repoPath, identity.branch, review.url, review.state].join('\0')
  if (settledReviews.has(key)) {
    return
  }
  settledReviews.add(key)
  void (async () => {
    const paths = await worktreePathsOnBranch(current, identity.repoPath, identity.branch)
    await current.recorder.releaseLinked(
      { pr: review.url, paths },
      review.state === 'merged' ? 'pr-merged' : 'pr-closed'
    )
  })().catch(warnWorkarea)
}

/** Linear issue state types `completed` and `canceled` both close the issue's work. */
export function noteWorkareaLinearIssueState(identifier: string, stateType: string): void {
  if (stateType === 'completed' || stateType === 'canceled') {
    void releaseWorkareaLinked({ linear: identifier })
  }
}

/** An Orca item moved to done: its number and the Dispatches it links release their leases. */
/** Resolves to how many leases it released. */
export function noteWorkareaItemDone(item: number, dispatches: readonly string[]): Promise<number> {
  return releaseWorkareaLinked({ item, dispatches })
}

function releaseWorkareaLinked(match: WorkareaLinkMatch): Promise<number> {
  return installed?.recorder.releaseLinked(match, 'issue-done') ?? Promise.resolve(0)
}

async function worktreePathsOnBranch(
  current: NonNullable<typeof installed>,
  repoPath: string,
  branch: string
): Promise<string[]> {
  const repo = current.store.getRepos().find((entry) => entry.path === repoPath)
  if (!repo) {
    return []
  }
  const wanted = shortBranch(branch)
  const listed = await current.runtime.listManagedWorktrees(
    `id:${repo.id}`,
    Number.MAX_SAFE_INTEGER
  )
  return listed.worktrees
    .filter((worktree) => !worktree.isMainWorktree && shortBranch(worktree.branch) === wanted)
    .map((worktree) => worktree.path)
}

function shortBranch(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

export function workareaClaimFactsFromMeta(
  meta: WorkareaMetaView | undefined,
  branch: string
): WorkareaClaimFacts {
  const comment = meta?.comment?.split('\n')[0]?.trim() ?? ''
  const purpose = comment || meta?.displayName || shortBranch(branch)
  return {
    bot: meta?.automationProvenance?.automationNameSnapshot ?? meta?.createdWithAgent ?? null,
    purpose,
    links: workareaLinksFromMeta(meta, [comment, meta?.displayName ?? ''].join(' '))
  }
}

function workareaLinksFromMeta(meta: WorkareaMetaView | undefined, text: string): WorkareaLinks {
  const attachments = [
    ...(meta?.linkedWorkItem ? [meta.linkedWorkItem] : []),
    ...(meta?.linkedItems ?? [])
  ]
  const pr = attachments.find(
    (entry) => entry.provider === 'github' && entry.type === 'pr' && entry.url
  )?.url
  const linear =
    meta?.linkedLinearIssue ??
    attachments.find((entry) => entry.provider === 'linear')?.linearIdentifier ??
    null
  return {
    pr: pr ?? null,
    linear,
    item: workareaItemNumber(text),
    dispatch: null
  }
}

/** `Item 1372` as bots write it in a title, comment or spec. */
export function workareaItemNumber(text: string): number | null {
  const match = /\bItem\s*#?(\d+)\b/i.exec(text)
  return match ? Number(match[1]) : null
}
