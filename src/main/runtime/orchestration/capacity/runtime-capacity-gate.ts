import { CapacityGate } from './capacity-gate'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

// A run whose completion was never observed must not hold a bot-turn slot forever.
const BOT_TURN_STALE_MS = 3 * 60 * 60 * 1000
const SESSION_SCAN_LIMIT = 5_000
const WORKTREE_SCAN_LIMIT = 100_000

type CapacityRuntime = Pick<
  OrcaRuntimeService,
  'requireStore' | 'getOrchestrationDb' | 'listTerminals' | 'listManagedWorktrees'
>

const gates = new WeakMap<CapacityRuntime, CapacityGate>()

/** This host's capacity admission for workers, bot turns and worktrees; one per runtime. */
export function capacityGateFor(runtime: CapacityRuntime): CapacityGate {
  let gate = gates.get(runtime)
  if (!gate) {
    gate = createRuntimeCapacityGate(runtime)
    gates.set(runtime, gate)
  }
  return gate
}

function createRuntimeCapacityGate(runtime: CapacityRuntime): CapacityGate {
  return new CapacityGate({
    settings: () => runtime.requireStore().getSettings(),
    activeWorkers: () => runtime.getOrchestrationDb().readActiveWorkerCapacity(),
    activeBotTurns: () => {
      const runs = runtime.requireStore().listAutomationRuns?.()
      if (!runs) {
        return undefined
      }
      const since = Date.now() - BOT_TURN_STALE_MS
      return runs.filter(
        (run) =>
          (run.status === 'dispatching' || run.status === 'dispatched') &&
          (run.dispatchedAt ?? run.startedAt ?? run.createdAt) >= since
      ).length
    },
    sessions: async (idleMinutes) => {
      const { terminals } = await runtime.listTerminals(undefined, SESSION_SCAN_LIMIT)
      const agents = terminals.filter(
        (terminal) => terminal.agentIdentity && terminal.connected && terminal.verdict !== 'exited'
      )
      const idleBefore = idleMinutes === null ? null : Date.now() - idleMinutes * 60_000
      // TODO(capacity): close idle sessions once a safe, user-visible close path exists; count only.
      const idle =
        idleBefore === null
          ? 0
          : agents.filter((terminal) => {
              const last = terminal.lastOutputAt ?? 0
              return last > 0 && last < idleBefore
            }).length
      return { live: agents.length, idle }
    },
    liveWorktrees: async () =>
      (await runtime.listManagedWorktrees(undefined, WORKTREE_SCAN_LIMIT)).worktrees.filter(
        (worktree) =>
          !worktree.isMainWorktree &&
          (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
      ).length
  })
}
