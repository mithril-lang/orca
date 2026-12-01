import type { RuntimeWorktreeLifecycleEvent } from '../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  appendWorkareaLedgerRow,
  readActiveWorkareaClaims,
  workareaClaimRow,
  workareaReleaseRow,
  type ActiveWorkareaClaim,
  type WorkareaLinks,
  type WorkareaReleaseReason
} from './workarea-ledger'

export type WorkareaClaimFacts = { bot: string | null; purpose: string; links: WorkareaLinks }

/** What the creator knew that the worktree's metadata does not carry (a worker's Dispatch). */
export type WorkareaClaimContext = {
  bot?: string | null
  purpose?: string
  links?: Partial<WorkareaLinks>
}

/** Any one field matching an active claim's link releases that claim. */
export type WorkareaLinkMatch = {
  pr?: string
  linear?: string
  item?: number
  dispatches?: readonly string[]
  paths?: readonly string[]
}

// Link-driven checks fire on every provider read; they consult a cached fold of the ledger.
const ACTIVE_CLAIMS_TTL_MS = 60_000

export class WorkareaLeaseRecorder {
  private readonly contexts = new Map<string, WorkareaClaimContext>()
  // Serializes read-then-append so this process never races itself.
  private tail: Promise<unknown> = Promise.resolve()
  private cached: { at: number; claims: ActiveWorkareaClaim[] } | null = null

  constructor(
    private readonly deps: {
      file: () => string
      /** Facts from the worktree's own metadata; read when `created` fires. */
      claimFacts: (
        event: Extract<RuntimeWorktreeLifecycleEvent, { kind: 'created' }>
      ) => WorkareaClaimFacts
      now?: () => Date
      warn?: (error: unknown) => void
    }
  ) {}

  /** Call from the creator's `onWorkspaceCreated`, which runs before `created` fires. */
  noteClaimContext(worktreeId: string, context: WorkareaClaimContext): void {
    this.contexts.set(worktreeId, { ...this.contexts.get(worktreeId), ...context })
  }

  worktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): Promise<void> {
    const context = this.contexts.get(event.worktreeId)
    this.contexts.delete(event.worktreeId)
    // Only git worktrees on this machine's disk are leases this ledger tracks.
    const local = (event.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
    if (!local || parseWorkspaceKey(event.worktreeId)?.type === 'folder') {
      return Promise.resolve()
    }
    if (event.kind === 'removed') {
      return this.serial(
        () => this.append(workareaReleaseRow(event.path, 'worktree-removed', this.now())),
        undefined
      )
    }
    // Read now: the metadata is current at the event, not when the queue reaches it.
    const facts = this.deps.claimFacts(event)
    return this.serial(async () => {
      const extra = context?.links ?? {}
      const links: WorkareaLinks = {
        pr: extra.pr ?? facts.links.pr,
        linear: extra.linear ?? facts.links.linear,
        item: extra.item ?? facts.links.item,
        dispatch: extra.dispatch ?? facts.links.dispatch
      }
      await this.append(
        workareaClaimRow(
          {
            path: event.path,
            bot: context?.bot ?? facts.bot,
            host: 'local',
            purpose: context?.purpose || facts.purpose,
            links
          },
          this.now()
        )
      )
    }, undefined)
  }

  /** Releases every active claim linked to the match; returns how many it released. */
  releaseLinked(match: WorkareaLinkMatch, reason: WorkareaReleaseReason): Promise<number> {
    return this.serial(async () => {
      if (!matchesAny(await this.activeClaims(false), match)) {
        return 0
      }
      // A cached hit is re-read fresh, so a release another writer already made is not repeated.
      const claims = (await this.activeClaims(true)).filter((claim) => matches(claim, match))
      for (const claim of claims) {
        await this.append(workareaReleaseRow(claim.path, reason, this.now()))
      }
      return claims.length
    }, 0)
  }

  private async activeClaims(fresh: boolean): Promise<ActiveWorkareaClaim[]> {
    const now = Date.now()
    if (!fresh && this.cached && now - this.cached.at < ACTIVE_CLAIMS_TTL_MS) {
      return this.cached.claims
    }
    const claims = await readActiveWorkareaClaims(this.deps.file())
    this.cached = { at: now, claims }
    return claims
  }

  private async append(row: Parameters<typeof appendWorkareaLedgerRow>[1]): Promise<void> {
    this.cached = null
    await appendWorkareaLedgerRow(this.deps.file(), row)
  }

  /** A failed write is logged, never thrown: the ledger must not fail a create or remove. */
  private serial<T>(work: () => Promise<T>, fallback: T): Promise<T> {
    const run = this.tail.then(work).catch((error: unknown) => {
      ;(this.deps.warn ?? warnWorkarea)(error)
      return fallback
    })
    this.tail = run
    return run
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }
}

function matchesAny(claims: readonly ActiveWorkareaClaim[], match: WorkareaLinkMatch): boolean {
  return claims.some((claim) => matches(claim, match))
}

function matches({ path, links }: ActiveWorkareaClaim, match: WorkareaLinkMatch): boolean {
  return (
    (match.pr !== undefined && links.pr !== null && samePr(links.pr, match.pr)) ||
    (match.linear !== undefined && links.linear?.toUpperCase() === match.linear.toUpperCase()) ||
    (match.item !== undefined && links.item === match.item) ||
    (links.dispatch !== null && (match.dispatches?.includes(links.dispatch) ?? false)) ||
    (match.paths?.includes(path) ?? false)
  )
}

function samePr(a: string, b: string): boolean {
  const normalize = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase()
  return normalize(a) === normalize(b)
}

export function warnWorkarea(error: unknown): void {
  console.warn('[workarea] ledger', error)
}
