import { describe, expect, it, vi } from 'vitest'
import { CapacityGate } from './capacity-gate'
import type { CapacityGateHost } from './capacity-gate-contract'
import type {
  CapacityAdmissionSettings,
  HostSnapshot
} from '../../../../shared/capacity/capacity-policy'

const NORMAL_WORKER = { kind: 'worker', lane: 'normal', createsWorktree: false } as const
const never = <T>() => new Promise<T>(() => undefined)

/** Generic Linux profile with the internal-disk floor out of the way of this machine's real disk. */
function hostGate(input: {
  settings?: CapacityAdmissionSettings
  workers?: { normal: number }
  sessions?: CapacityGateHost['sessions']
  probeTimeoutMs?: number
}): CapacityGate {
  return new CapacityGate(
    {
      settings: () => ({
        capacityAdmission: {
          mode: 'enforce',
          overrides: { minInternalFreeGb: 0.001 },
          ...input.settings
        }
      }),
      activeWorkers: () => ({ normal: input.workers?.normal ?? 0, build_test: 0 }),
      activeBotTurns: () => 0,
      sessions: input.sessions ?? (async () => ({ live: 0, idle: 0 })),
      liveWorktrees: async () => 0
    },
    'linux',
    {},
    { probeTimeoutMs: input.probeTimeoutMs ?? 60_000 }
  )
}

function enforcingVkeGate(snapshot: HostSnapshot): CapacityGate {
  const gate = hostGate({ settings: { profile: 'vke', overrides: {} } })
  vi.spyOn(gate, 'snapshot').mockReturnValue(snapshot)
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
      request: NORMAL_WORKER,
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

describe('CapacityGate host probes', () => {
  it('in observe mode never waits for a probe and records the decision as unknown', async () => {
    const gate = hostGate({ settings: { mode: 'observe' }, sessions: never })

    const decision = await gate.check(NORMAL_WORKER, 'first start')

    expect(decision).toMatchObject({
      decision: 'admit',
      observed: { limit: 'internal_disk', current: null }
    })
    expect(gate.records.observations()).toEqual([
      expect.objectContaining({
        label: 'first start',
        reason: expect.objectContaining({ current: null })
      })
    ])
  })

  it('times out a hung probe and keeps the metrics that did answer', async () => {
    const gate = hostGate({ sessions: never, probeTimeoutMs: 50 })

    await gate.refresh()

    const snapshot = gate.snapshot()
    expect(snapshot.liveSessions).toBeUndefined()
    expect(snapshot.liveWorktrees).toBe(0)
    expect(snapshot.freeDiskGb?.internal).toBeGreaterThan(0)
  })

  it('in enforce mode queues on an unread disk and admits once the probe lands', async () => {
    const gate = hostGate({})
    const start = vi.fn(async () => 'started')

    const first = await gate.admitOrQueue({ request: NORMAL_WORKER, label: 'w', start })
    expect(first).toMatchObject({ queued: { reason: { limit: 'internal_disk', current: null } } })

    await gate.refresh()

    await vi.waitFor(() => expect(start).toHaveBeenCalledWith(true, expect.any(Function)))
    expect(gate.queueView()).toEqual([])
    gate.dispose()
  })
})

describe('CapacityGate enforce bookkeeping', () => {
  it('stops reserving a slot once the started worker is counted by the host', async () => {
    const workers = { normal: 4 }
    const gate = hostGate({ workers })
    await gate.refresh()
    void gate.admitOrQueue({
      request: NORMAL_WORKER,
      label: 'a',
      start: async (_queued, counted) => {
        workers.normal += 1
        counted()
        return never()
      }
    })
    await vi.waitFor(() => expect(workers.normal).toBe(5))

    const second = await gate.admitOrQueue({
      request: NORMAL_WORKER,
      label: 'b',
      start: async () => 'b started'
    })

    expect(second).toEqual({ started: 'b started' })
  })

  it('records a queued start that fails once it runs', async () => {
    const workers = { normal: 6 }
    const gate = hostGate({ workers })
    await gate.refresh()
    const queued = await gate.admitOrQueue({
      request: NORMAL_WORKER,
      label: 'doomed',
      start: async () => {
        throw new Error('setup failed')
      }
    })
    expect(queued).toMatchObject({ queued: { reason: { limit: 'workers' } } })

    workers.normal = 5
    await gate.drain()

    await vi.waitFor(() =>
      expect(gate.records.failures()).toEqual([
        expect.objectContaining({ kind: 'worker', label: 'doomed', error: 'setup failed' })
      ])
    )
    gate.dispose()
  })

  it('drains again when capacity frees while a drain is already running', async () => {
    const workers = { normal: 6 }
    const gate = hostGate({ workers })
    await gate.refresh()
    const start = vi.fn(async () => 'started')
    await gate.admitOrQueue({ request: NORMAL_WORKER, label: 'w', start })

    const running = gate.drain()
    workers.normal = 5
    void gate.drain()
    await running

    expect(start).toHaveBeenCalledTimes(1)
    gate.dispose()
  })
})
