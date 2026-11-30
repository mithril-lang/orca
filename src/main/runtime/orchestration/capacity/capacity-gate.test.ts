import { describe, expect, it, vi } from 'vitest'
import { CapacityGate } from './capacity-gate'
import type { HostSnapshot } from '../../../../shared/capacity/capacity-policy'

function enforcingVkeGate(snapshot: HostSnapshot): CapacityGate {
  const gate = new CapacityGate(
    {
      settings: () => ({ capacityAdmission: { mode: 'enforce', profile: 'vke' } }),
      activeWorkers: () => undefined,
      activeBotTurns: () => undefined,
      sessions: async () => undefined,
      liveWorktrees: async () => undefined
    },
    'linux',
    {}
  )
  vi.spyOn(gate, 'snapshot').mockResolvedValue(snapshot)
  return gate
}

describe('CapacityGate lanes', () => {
  it('starts a normal worker while a build/test worker waits for its own lane', async () => {
    const gate = enforcingVkeGate({
      activeWorkers: { normal: 0, build_test: 1 },
      worktreeVolumeFreePct: 50,
      memoryHeadroomGb: 20
    })
    const buildTest = await gate.admitOrQueue({
      request: { kind: 'worker', lane: 'build_test', createsWorktree: false },
      label: 'build',
      start: async () => 'build started'
    })
    expect(buildTest).toMatchObject({
      queued: { reason: { limit: 'workers_build_test', current: 1, max: 1 } }
    })

    const normal = await gate.admitOrQueue({
      request: { kind: 'worker', lane: 'normal', createsWorktree: false },
      label: 'normal',
      start: async () => 'normal started'
    })

    expect(normal).toEqual({ started: 'normal started' })
    expect(gate.queueView()).toEqual([
      expect.objectContaining({ label: 'build', position: 1, kind: 'worker' })
    ])
    gate.dispose()
  })
})
