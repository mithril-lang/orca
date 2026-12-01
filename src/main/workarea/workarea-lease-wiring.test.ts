import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeWorktreeLifecycleEvent } from '../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  noteWorkareaClaimContext,
  noteWorkareaHostedReview,
  noteWorkareaItemDone,
  noteWorkareaLinearIssueState,
  recordWorkareaWorktreeLifecycle,
  wireWorkareaLedger,
  type WorkareaMetaView
} from './workarea-lease-wiring'

let dir: string
let file: string
let listeners: ((event: RuntimeWorktreeLifecycleEvent) => void)[]
let metas: Record<string, WorkareaMetaView>
let unwire: () => void

const REPO = { id: 'repo1', path: '/repos/app' }

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'workarea-wiring-'))
  file = path.join(dir, 'ledger.jsonl')
  listeners = []
  metas = {}
  unwire = wireWorkareaLedger(
    {
      getWorktreeMeta: (id) => metas[id],
      getRepos: () => [REPO]
    },
    {
      onWorktreeLifecycle: (listener) => {
        listeners.push(listener)
        return () => {}
      },
      listManagedWorktrees: async () => ({
        worktrees: [
          { path: '/repos/app', branch: 'refs/heads/main', isMainWorktree: true },
          { path: '/wt/feature', branch: 'refs/heads/feature' },
          { path: '/wt/other', branch: 'refs/heads/other' }
        ]
      })
    },
    { WORKAREA_LEDGER: file }
  )
})

afterEach(async () => {
  unwire()
  await rm(dir, { recursive: true, force: true })
})

async function rows(count: number): Promise<Record<string, unknown>[]> {
  let parsed: Record<string, unknown>[] = []
  await vi.waitFor(async () => {
    const text = await readFile(file, 'utf8').catch(() => '')
    parsed = text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    expect(parsed).toHaveLength(count)
  })
  return parsed
}

function created(worktreeId: string, worktreePath: string, branch = 'feature') {
  for (const listener of listeners) {
    listener({ kind: 'created', worktreeId, path: worktreePath, branch })
  }
}

function review(state: HostedReviewInfo['state'], number: number) {
  return { state, url: `https://github.com/o/r/pull/${number}` }
}

describe('workarea lease hooks', () => {
  it('claims a created worktree with links from its metadata', async () => {
    metas['repo1::/wt/feature'] = {
      comment: 'Fix login (Item 1372)',
      linkedLinearIssue: 'ENG-42',
      linkedWorkItem: {
        provider: 'github',
        type: 'pr',
        number: 9,
        title: 'Fix',
        url: 'https://github.com/o/r/pull/9'
      },
      createdWithAgent: 'codex'
    }
    created('repo1::/wt/feature', '/wt/feature')
    const [claim] = await rows(1)
    expect(claim).toMatchObject({
      event: 'claim',
      path: '/wt/feature',
      kind: 'git-worktree',
      bot: 'codex',
      host: 'local',
      purpose: 'Fix login (Item 1372)',
      // `Item 1372` in free text is not a link: it may name another item than the work's own.
      links: { pr: 'https://github.com/o/r/pull/9', linear: 'ENG-42', item: null, dispatch: null },
      source: 'orca'
    })
  })

  it("names a worker's Dispatch noted before the create event", async () => {
    noteWorkareaClaimContext('repo1::/wt/w', {
      bot: 'claude',
      purpose: 'Ledger hooks ctx_abc',
      links: { dispatch: 'ctx_abc', item: 7 }
    })
    created('repo1::/wt/w', '/wt/w')
    const [claim] = await rows(1)
    expect(claim).toMatchObject({
      bot: 'claude',
      purpose: 'Ledger hooks ctx_abc',
      links: { pr: null, linear: null, item: 7, dispatch: 'ctx_abc' }
    })
  })

  it('skips folder workspaces and worktrees on other hosts', async () => {
    recordWorkareaWorktreeLifecycle({
      kind: 'created',
      worktreeId: 'folder:f1',
      path: '/f',
      branch: ''
    })
    recordWorkareaWorktreeLifecycle({
      kind: 'created',
      worktreeId: 'repo1::/remote',
      path: '/remote',
      branch: 'x',
      hostId: 'ssh:box'
    })
    recordWorkareaWorktreeLifecycle({ kind: 'removed', worktreeId: 'repo1::/gone', path: '/gone' })
    const [only] = await rows(1)
    expect(only).toMatchObject({ event: 'release', path: '/gone', reason: 'worktree-removed' })
  })

  it('releases on PR merge or close by branch, once', async () => {
    created('repo1::/wt/feature', '/wt/feature')
    created('repo1::/wt/other', '/wt/other', 'other')
    await rows(2)
    const identity = {
      repoPath: '/repos/app',
      executionHostId: 'local' as const,
      branch: 'feature'
    }
    noteWorkareaHostedReview(identity, review('open', 3))
    noteWorkareaHostedReview(identity, review('merged', 3))
    noteWorkareaHostedReview(identity, review('merged', 3))
    const all = await rows(3)
    expect(all[2]).toMatchObject({ event: 'release', path: '/wt/feature', reason: 'pr-merged' })
    noteWorkareaHostedReview({ ...identity, branch: 'other' }, review('closed', 4))
    expect((await rows(4))[3]).toMatchObject({ path: '/wt/other', reason: 'pr-closed' })
  })

  it('releases on a done Linear issue or Orca item, matched through the claim links', async () => {
    metas['repo1::/wt/l'] = { comment: '', linkedLinearIssue: 'ENG-5' }
    noteWorkareaClaimContext('repo1::/wt/d', { links: { dispatch: 'ctx_d' } })
    created('repo1::/wt/l', '/wt/l')
    created('repo1::/wt/d', '/wt/d')
    await rows(2)
    noteWorkareaLinearIssueState('ENG-5', 'started')
    noteWorkareaLinearIssueState('eng-5', 'completed')
    expect((await rows(3))[2]).toMatchObject({ path: '/wt/l', reason: 'issue-done' })
    void noteWorkareaItemDone(99, ['ctx_d'])
    expect((await rows(4))[3]).toMatchObject({ path: '/wt/d', reason: 'issue-done' })
    expect(await noteWorkareaItemDone(99, ['ctx_d'])).toBe(0)
    await rows(4)
  })
})
