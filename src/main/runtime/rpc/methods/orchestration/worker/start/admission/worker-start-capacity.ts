import type { CapacityGate } from '../../../../../../orchestration/capacity/capacity-gate'
import type { TaskRow } from '../../../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { internalDiskWorktreeHint } from '../../../../../../orchestration/capacity/internal-disk-worktree-hint'
import type {
  CapacityDecision,
  CapacityRequest
} from '../../../../../../../../shared/capacity/capacity-policy'

type WorkerStartCapacityParams = {
  capacityClass?: 'normal' | 'build_test'
  worktree?: string
  taskTitle?: string
  spec?: string
  task?: string
}

export type LocalWorkerStartAdmission = {
  value: unknown
  capacity:
    | { status: 'admitted'; reason: null }
    | { status: 'deferred'; reason: Extract<CapacityDecision, { decision: 'queue' }>['reason'] }
}

/** Starts the worker now, or queues it and returns a `queued` receipt naming the full limit. */
export async function admitLocalWorkerStart(input: {
  gate: CapacityGate
  params: WorkerStartCapacityParams
  existingTask?: TaskRow
  exempt: boolean
  peerCaller: boolean
  start: (queued: boolean, counted: () => void) => Promise<unknown>
  /** Runs once when the start is queued, before its receipt returns. */
  onQueued: () => void
}): Promise<LocalWorkerStartAdmission> {
  if (input.exempt) {
    return {
      value: await input.start(false, () => undefined),
      capacity: { status: 'admitted', reason: null }
    }
  }
  const { params } = input
  const request: Extract<CapacityRequest, { kind: 'worker' }> = {
    kind: 'worker',
    lane: params.capacityClass ?? 'normal',
    createsWorktree: params.worktree === 'new-child' || params.worktree === 'new-top-level'
  }
  const result = await input.gate.admitOrQueue({
    request,
    label: workerLabel(params, input.existingTask),
    start: input.start,
    // A paired home expects a started receipt, so it gets a refusal naming the limit instead.
    queueWhenFull: !input.peerCaller
  })
  if ('refused' in result) {
    const hint = request.createsWorktree
      ? await internalDiskWorktreeHint({
          reason: result.refused,
          worktreeBasePath: input.gate.policy().worktreeVolumePath
        })
      : null
    throw new OrchestrationError(
      'capacity_exhausted',
      `This server is at capacity: ${result.refused.message}. No effects were applied; ${hint ?? 'retry later.'}`,
      {
        effectsApplied: false,
        capacity: result.refused,
        failure: {
          class: 'capacity_deferred',
          reason: 'capacity_limit',
          retryOwner: 'organizer',
          ...capacityResource(result.refused.limit)
        }
      }
    )
  }
  if ('started' in result) {
    return { value: result.started, capacity: { status: 'admitted', reason: null } }
  }
  input.onQueued()
  return {
    value: {
      ...result.queued,
      failure: {
        class: 'capacity_deferred',
        reason: 'capacity_limit',
        retryOwner: 'organizer',
        ...capacityResource(result.queued.reason.limit)
      }
    },
    capacity: { status: 'deferred', reason: result.queued.reason }
  }
}

const CAPACITY_RESOURCES: Record<string, string> = {
  internal_disk: 'disk',
  worktree_volume: 'disk',
  swap: 'memory',
  memory_headroom: 'memory',
  build_test_memory_headroom: 'memory',
  workers: 'worker',
  workers_normal: 'worker',
  workers_build_test: 'worker',
  workspace_workers: 'worker',
  live_sessions: 'live_session',
  live_worktrees: 'worktree_count'
}

function capacityResource(limit: string): { resource?: string } {
  const resource = CAPACITY_RESOURCES[limit]
  return resource ? { resource } : {}
}

function workerLabel(params: WorkerStartCapacityParams, task?: TaskRow): string {
  const text = params.taskTitle ?? task?.task_title ?? params.spec ?? task?.spec ?? params.task
  const line = (text ?? 'worker').split('\n')[0]!.trim()
  return line.length > 80 ? `${line.slice(0, 77)}...` : line
}
