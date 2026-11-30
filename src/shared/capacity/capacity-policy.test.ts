import { describe, expect, it } from 'vitest'
import { admit } from './capacity-admit'
import {
  defaultCapacityPolicy,
  resolveCapacityPolicy,
  type CapacityRequest,
  type HostSnapshot
} from './capacity-policy'

const mac = defaultCapacityPolicy('local-mac')
const vke = defaultCapacityPolicy('vke', 'vc2-6c-16gb')

const healthy: HostSnapshot = {
  activeWorkers: { normal: 0, build_test: 0 },
  activeBotTurns: 0,
  liveSessions: 0,
  liveWorktrees: 0,
  freeDiskGb: { internal: 100 },
  worktreeVolumeFreePct: 50,
  swapUsedGb: 0,
  memoryHeadroomGb: 20
}
const worker: CapacityRequest = { kind: 'worker', lane: 'normal', createsWorktree: true }
const buildWorker: CapacityRequest = { kind: 'worker', lane: 'build_test', createsWorktree: false }

function limitOf(snapshot: HostSnapshot, request: CapacityRequest, policy = mac) {
  const decision = admit(policy, { ...healthy, ...snapshot }, request)
  return decision.decision === 'queue' ? decision.reason.limit : 'admit'
}

describe('admit boundaries on the local Mac policy', () => {
  it.each([
    ['workers', { activeWorkers: { normal: 5, build_test: 0 } }, 'admit'],
    ['workers', { activeWorkers: { normal: 6, build_test: 0 } }, 'workers'],
    ['workers', { activeWorkers: { normal: 4, build_test: 3 } }, 'workers'],
    ['sessions', { liveSessions: 17 }, 'admit'],
    ['sessions', { liveSessions: 18 }, 'live_sessions'],
    ['sessions', { liveSessions: 19 }, 'live_sessions'],
    ['worktrees', { liveWorktrees: 47 }, 'admit'],
    ['worktrees', { liveWorktrees: 48 }, 'live_worktrees'],
    ['worktrees', { liveWorktrees: 49 }, 'live_worktrees'],
    ['internal disk', { freeDiskGb: { internal: 31 } }, 'admit'],
    ['internal disk', { freeDiskGb: { internal: 30 } }, 'admit'],
    ['internal disk', { freeDiskGb: { internal: 29 } }, 'internal_disk'],
    ['worktree volume', { worktreeVolumeFreePct: 11 }, 'admit'],
    ['worktree volume', { worktreeVolumeFreePct: 10 }, 'admit'],
    ['worktree volume', { worktreeVolumeFreePct: 9 }, 'worktree_volume'],
    ['swap', { swapUsedGb: 3 }, 'admit'],
    ['swap', { swapUsedGb: 4 }, 'admit'],
    ['swap', { swapUsedGb: 5 }, 'swap']
  ] as const)('%s %j -> %s', (_name, snapshot, expected) => {
    expect(limitOf(snapshot, worker)).toBe(expected)
  })

  it.each([
    [11, 'admit'],
    [12, 'bot_turns'],
    [13, 'bot_turns']
  ] as const)('bot turns %i -> %s', (activeBotTurns, expected) => {
    expect(limitOf({ activeBotTurns }, { kind: 'bot_turn' })).toBe(expected)
  })

  it('checks live worktrees only for a worker that creates one', () => {
    expect(
      limitOf({ liveWorktrees: 48 }, { kind: 'worker', lane: 'normal', createsWorktree: false })
    ).toBe('admit')
    expect(limitOf({ liveWorktrees: 48 }, { kind: 'worktree' })).toBe('live_worktrees')
  })

  it('returns a structured reason the CLI can print', () => {
    expect(admit(mac, { ...healthy, activeWorkers: { normal: 6, build_test: 0 } }, worker)).toEqual(
      {
        decision: 'queue',
        reason: { limit: 'workers', current: 6, max: 6, unit: 'count', message: 'workers 6/6' },
        warnings: []
      }
    )
  })
})

describe('admit on the VKE policy', () => {
  it.each([
    [{ activeWorkers: { normal: 4, build_test: 0 } }, worker, 'admit'],
    [{ activeWorkers: { normal: 5, build_test: 0 } }, worker, 'workers_normal'],
    [{ activeWorkers: { normal: 5, build_test: 0 } }, buildWorker, 'admit'],
    [{ activeWorkers: { normal: 0, build_test: 1 } }, buildWorker, 'workers_build_test'],
    [{ activeWorkers: { normal: 5, build_test: 1 } }, buildWorker, 'workers'],
    [{ memoryHeadroomGb: 13 }, buildWorker, 'admit'],
    [{ memoryHeadroomGb: 12 }, buildWorker, 'admit'],
    [{ memoryHeadroomGb: 11 }, buildWorker, 'build_test_memory_headroom'],
    [{ memoryHeadroomGb: 11 }, worker, 'admit'],
    [{ memoryHeadroomGb: 6 }, worker, 'admit'],
    [{ memoryHeadroomGb: 5 }, worker, 'memory_headroom'],
    [{ memoryHeadroomGb: 5 }, { kind: 'bot_turn' }, 'memory_headroom'],
    [{ worktreeVolumeFreePct: 15 }, { kind: 'worktree' }, 'admit'],
    [{ worktreeVolumeFreePct: 14 }, { kind: 'worktree' }, 'worktree_volume']
  ] as const)('%j %j -> %s', (snapshot, request, expected) => {
    expect(limitOf(snapshot, request, vke)).toBe(expected)
  })

  it('clamps an override above the physical normal-turn ceiling', () => {
    const policy = resolveCapacityPolicy({
      settings: { profile: 'vke', overrides: { maxWorkersByLane: { normal: 20 } } },
      platform: 'linux',
      env: {}
    })
    expect(policy.maxWorkersByLane.normal).toBe(8)
  })

  it('honours a per-Workspace slot override', () => {
    const request: CapacityRequest = {
      ...worker,
      workspace: {
        workspaceId: 'ws_pro',
        maxWorkersByLane: { normal: 2 },
        activeWorkersByLane: { normal: 2, build_test: 0 }
      }
    }
    expect(limitOf({}, request, vke)).toBe('workspace_workers')
  })
})

describe('admit kill switch and missing metrics', () => {
  const full: HostSnapshot = {
    activeWorkers: { normal: 99, build_test: 0 },
    freeDiskGb: { internal: 0 },
    swapUsedGb: 99
  }

  it('admits everything when the env kill switch is set', () => {
    const policy = resolveCapacityPolicy({
      platform: 'darwin',
      env: { ORCA_CAPACITY_ADMISSION: 'off' }
    })
    expect(admit(policy, full, worker)).toEqual({ decision: 'admit', warnings: [] })
  })

  it('admits everything when the mode setting is off', () => {
    const policy = resolveCapacityPolicy({
      settings: { mode: 'off' },
      platform: 'darwin',
      env: {}
    })
    expect(admit(policy, full, worker).decision).toBe('admit')
  })

  it('fails open with a warning when a count or memory metric is missing', () => {
    const decision = admit(
      mac,
      { freeDiskGb: { internal: 100 }, worktreeVolumeFreePct: 50 },
      worker
    )
    expect(decision.decision).toBe('admit')
    expect(decision.warnings).toEqual([
      'workers: metric unavailable; admitted without this check',
      'live_sessions: metric unavailable; admitted without this check',
      'live_worktrees: metric unavailable; admitted without this check',
      'swap: metric unavailable; admitted without this check'
    ])
  })

  it('fails closed when a disk watermark cannot be measured', () => {
    expect(limitOf({ freeDiskGb: {} }, worker)).toBe('internal_disk')
    expect(limitOf({ worktreeVolumeFreePct: undefined }, { kind: 'worktree' })).toBe(
      'worktree_volume'
    )
  })

  it('checks the worktree volume only for a request that creates a worktree', () => {
    const unread = { worktreeVolumeFreePct: undefined }
    expect(limitOf(unread, { kind: 'worker', lane: 'normal', createsWorktree: false })).toBe(
      'admit'
    )
    expect(limitOf(unread, worker)).toBe('worktree_volume')
  })
})

describe('resolveCapacityPolicy mode', () => {
  it('defaults to observe, takes the setting, and lets the env kill switch win', () => {
    expect(resolveCapacityPolicy({ platform: 'darwin', env: {} })).toMatchObject({
      mode: 'observe',
      modeSource: 'default'
    })
    expect(
      resolveCapacityPolicy({ settings: { mode: 'enforce' }, platform: 'darwin', env: {} })
    ).toMatchObject({ mode: 'enforce', modeSource: 'setting' })
    expect(
      resolveCapacityPolicy({
        settings: { mode: 'enforce' },
        platform: 'darwin',
        env: { ORCA_CAPACITY_ADMISSION: 'off' }
      })
    ).toMatchObject({ mode: 'off', modeSource: 'env' })
  })

  it('still computes the would-be decision in observe mode', () => {
    const observing = resolveCapacityPolicy({ platform: 'darwin', env: {} })
    expect(limitOf({ activeWorkers: { normal: 6, build_test: 0 } }, worker, observing)).toBe(
      'workers'
    )
  })
})

describe('resolveCapacityPolicy host selection', () => {
  it('selects VKE from ORCA_VKE_PLAN and the Mac policy on darwin', () => {
    expect(
      resolveCapacityPolicy({ platform: 'linux', env: { ORCA_VKE_PLAN: 'vc2-4c-8gb' } })
    ).toMatchObject({ id: 'vke:vc2-4c-8gb', maxWorkers: 5, maxWorkersByLane: { build_test: 0 } })
    expect(resolveCapacityPolicy({ platform: 'darwin', env: {} })).toMatchObject({
      id: 'local-mac',
      maxWorkers: 6,
      maxSwapUsedGb: 4
    })
    expect(
      resolveCapacityPolicy({ settings: { profile: 'generic' }, platform: 'darwin', env: {} })
    ).toMatchObject({ id: 'generic', maxSwapUsedGb: null })
  })
})
