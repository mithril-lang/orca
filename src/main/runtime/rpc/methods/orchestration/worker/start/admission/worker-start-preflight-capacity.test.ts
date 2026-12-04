import { describe, expect, it, vi } from 'vitest'
import { admitLocalWorkerStart } from './worker-start-capacity'
import { CapacityGate } from '../../../../../../orchestration/capacity/capacity-gate'

describe('worker-start preflight and capacity are independent outcomes', () => {
  it('does not let an admitting capacity result overwrite a failed preflight', async () => {
    const gate = new CapacityGate(
      {
        settings: () => ({ capacityAdmission: { mode: 'off' } }),
        activeWorkers: () => ({ normal: 0, build_test: 0 }),
        activeBotTurns: () => 0,
        sessions: async () => ({ live: 0, idle: 0 }),
        liveWorktrees: async () => 0
      },
      'linux',
      {}
    )
    const start = vi.fn(async () => ({
      state: 'failed',
      preflight: { status: 'failed', reason: 'workspace_path_missing' }
    }))

    const decision = await admitLocalWorkerStart({
      gate,
      params: { worktree: 'new-top-level' },
      exempt: false,
      peerCaller: false,
      start,
      onQueued: () => {}
    })

    expect(decision).toMatchObject({
      value: { preflight: { status: 'failed', reason: 'workspace_path_missing' } },
      capacity: { status: 'admitted', reason: null }
    })
    gate.dispose()
  })

  it('reports a capacity defer separately from a passed preflight', async () => {
    const gate = new CapacityGate(
      {
        settings: () => ({ capacityAdmission: { mode: 'off' } }),
        activeWorkers: () => ({ normal: 0, build_test: 0 }),
        activeBotTurns: () => 0,
        sessions: async () => ({ live: 0, idle: 0 }),
        liveWorktrees: async () => 0
      },
      'linux',
      {}
    )
    vi.spyOn(gate, 'admitOrQueue').mockResolvedValue({
      queued: {
        status: 'queued',
        queue: { id: 'queue-1', position: 1, kind: 'worker' },
        reason: {
          limit: 'workers',
          current: 6,
          max: 6,
          unit: 'count',
          message: 'all worker slots are busy'
        },
        message: 'queued'
      }
    })

    const result = await admitLocalWorkerStart({
      gate,
      params: { worktree: 'new-top-level' },
      exempt: false,
      peerCaller: false,
      start: async () => ({ state: 'ready' }),
      onQueued: () => {}
    })

    expect(result).toMatchObject({
      value: { status: 'queued' },
      capacity: { status: 'deferred', reason: { limit: 'workers' } }
    })
    gate.dispose()
  })
})
