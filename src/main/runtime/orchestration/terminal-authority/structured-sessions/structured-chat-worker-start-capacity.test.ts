// worker-start at the host's worker limit is queued, not refused, and starts once a slot frees.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  defaultCapacityPolicy,
  type HostSnapshot
} from '../../../../../shared/capacity/capacity-policy'
import { capacityGateFor } from '../../capacity/runtime-capacity-gate'
import {
  COORDINATOR,
  PEER_CHAT,
  WAIT,
  call,
  coordinatorRunAndTask,
  db,
  openChat,
  runtime,
  settleTurn
} from './structured-chat-coordinator-mail-rig.test-fixture'
import type { placeWorkerAgent } from '../../../rpc/methods/orchestration/worker/start/placement/worker-start-agent-placement'

const WORKER = formatOrcaSessionAddress(testOrcaSessionId(PEER_CHAT))

type WorkspaceLookup = {
  showManagedTerminalWorkspace: (
    ...args: Parameters<typeof runtime.showManagedTerminalWorkspace>
  ) => Promise<Awaited<ReturnType<typeof placeWorkerAgent>>['worktree']>
}

beforeEach(() => {
  vi.spyOn<WorkspaceLookup, 'showManagedTerminalWorkspace'>(
    runtime,
    'showManagedTerminalWorkspace'
  ).mockImplementation(async (selector) => ({ id: selector.replace(/^id:/, ''), repoId: 'repo' }))
})

function atWorkerLimit(mode: 'observe' | 'enforce') {
  const gate = capacityGateFor(runtime)
  const state = { activeNormal: 6 }
  vi.spyOn(gate, 'policy').mockReturnValue({ ...defaultCapacityPolicy('local-mac'), mode })
  vi.spyOn(gate, 'snapshot').mockImplementation(async (): Promise<HostSnapshot> => ({
    activeWorkers: { normal: state.activeNormal, build_test: 0 },
    activeBotTurns: 0,
    liveSessions: 2,
    liveWorktrees: 3,
    freeDiskGb: { internal: 100 },
    worktreeVolumeFreePct: 50,
    swapUsedGb: 1
  }))
  return { gate, state }
}

describe('worker-start capacity admission', () => {
  it('queues a start at 6/6 workers and starts it when a slot frees', async () => {
    await openChat(COORDINATOR)
    const worker = await openChat(PEER_CHAT)
    const { taskId } = await coordinatorRunAndTask()
    const { gate, state } = atWorkerLimit('enforce')

    const receipt = await call(
      'orchestration.workerStart',
      { task: taskId, terminal: WORKER },
      { sessionId: COORDINATOR }
    )

    expect(receipt).toMatchObject({
      status: 'queued',
      queue: { position: 1, kind: 'worker' },
      reason: { limit: 'workers', current: 6, max: 6, unit: 'count', message: 'workers 6/6' }
    })
    expect(String(receipt.message)).toMatch(/^queued: workers 6\/6\./)
    expect(db.getDispatchContext(taskId)).toBeUndefined()
    expect(worker.turns).toHaveLength(0)

    state.activeNormal = 5
    await gate.drain()

    await vi.waitFor(() => expect(worker.turns).toHaveLength(1), WAIT)
    await settleTurn(PEER_CHAT, 0)
    await vi.waitFor(
      () => expect(db.getDispatchContext(taskId)?.assignee_handle).toBe(WORKER),
      WAIT
    )
    expect(gate.queueView()).toEqual([])
  })

  it('in observe mode starts at 6/6 workers and records what enforce would have queued', async () => {
    await openChat(COORDINATOR)
    const worker = await openChat(PEER_CHAT)
    const { taskId } = await coordinatorRunAndTask()
    const { gate } = atWorkerLimit('observe')

    const started = call(
      'orchestration.workerStart',
      { task: taskId, terminal: WORKER },
      { sessionId: COORDINATOR }
    )
    await vi.waitFor(() => expect(worker.turns).toHaveLength(1), WAIT)
    await settleTurn(PEER_CHAT, 0)

    expect(await started).toMatchObject({ state: 'ready' })
    expect(gate.queueView()).toEqual([])
    expect(gate.observationView()).toEqual([
      expect.objectContaining({
        kind: 'worker',
        reason: expect.objectContaining({ limit: 'workers', current: 6, max: 6 })
      })
    ])
  })
})
