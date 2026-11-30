import { capacityGateFor } from './runtime-capacity-gate'
import { CapacityRefusedError } from './capacity-refused-error'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'

type WorktreeCapacityRepo = {
  connectionId?: string | null
  executionHostId?: string | null
  kind?: string
}

/** Resolves the repo, refusing a new worktree on this host when capacity is exhausted. */
export async function showRepoWithinCapacity<Selector, Repo extends WorktreeCapacityRepo>(
  runtime: Parameters<typeof capacityGateFor>[0] & {
    showRepo(selector: Selector): Promise<Repo>
  },
  selector: Selector
): Promise<Repo> {
  const repo = await runtime.showRepo(selector)
  // Only worktrees this host stores count; an SSH or paired-runtime repo is another host's disk.
  const local = getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID && repo.kind !== 'folder'
  if (local) {
    const decision = await capacityGateFor(runtime).check({ kind: 'worktree' }, 'worktree create')
    if (decision.decision === 'queue') {
      throw new CapacityRefusedError('worktree create', decision.reason)
    }
  }
  return repo
}
