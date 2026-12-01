import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkareaLeaseRecorder, type WorkareaClaimFacts } from './workarea-lease-recorder'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'workarea-recorder-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const FACTS: WorkareaClaimFacts = {
  bot: null,
  purpose: 'x',
  links: { pr: null, linear: null, item: null, dispatch: null }
}

describe('workarea lease recorder fails open', () => {
  it('never fails a create or remove when the ledger cannot be written', async () => {
    const warn = vi.fn()
    // A directory where the ledger file should be: every append fails.
    const recorder = new WorkareaLeaseRecorder({ file: () => dir, claimFacts: () => FACTS, warn })
    await expect(
      recorder.worktreeLifecycle({
        kind: 'created',
        worktreeId: 'r::/wt',
        path: '/wt',
        branch: 'b'
      })
    ).resolves.toBeUndefined()
    await expect(
      recorder.worktreeLifecycle({ kind: 'removed', worktreeId: 'r::/wt', path: '/wt' })
    ).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('never fails a create when reading its claim facts throws', async () => {
    const warn = vi.fn()
    const recorder = new WorkareaLeaseRecorder({
      file: () => path.join(dir, 'ledger.jsonl'),
      claimFacts: () => {
        throw new Error('store unavailable')
      },
      warn
    })
    await expect(
      recorder.worktreeLifecycle({
        kind: 'created',
        worktreeId: 'r::/wt',
        path: '/wt',
        branch: 'b'
      })
    ).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(new Error('store unavailable'))
  })
})
