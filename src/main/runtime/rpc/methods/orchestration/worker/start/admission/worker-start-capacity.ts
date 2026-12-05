import type { CapacityGate } from '../../../../../../orchestration/capacity/capacity-gate'
import type { TaskRow } from '../../../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { internalDiskWorktreeHint } from '../../../../../../orchestration/capacity/internal-disk-worktree-hint'
import type { CapacityRequest } from '../../../../../../../../shared/capacity/capacity-policy'
import type { RpcContext } from '../../../../../core'
import { capacityGateFor } from '../../../../../../orchestration/capacity/runtime-capacity-gate'

type WorkerStartCapacityParams = {
  capacityClass?: 'normal' | 'build_test'
  worktree?: string
  taskTitle?: string
  spec?: string
  task?: string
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
}): Promise<unknown> {
  if (input.exempt) {
    return input.start(false, () => undefined)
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
      { effectsApplied: false, capacity: result.refused }
    )
  }
  if ('started' in result) {
    return result.started
  }
  input.onQueued()
  return result.queued
}

/** admitLocalWorkerStart on this host's gate. A follow-up continues work that already held a slot,
 *  so it is never queued; a paired home expects a started receipt, so it is refused instead of queued;
 *  a queued start opens its request's receipt now, since worker-start receipts are otherwise written
 *  with the Dispatch. */
export function admitRuntimeWorkerStart(
  ctx: Pick<RpcContext, 'runtime' | 'orchestrationMutation' | 'orchestrationCaller'>,
  input: Pick<Parameters<typeof admitLocalWorkerStart>[0], 'params' | 'existingTask' | 'start'> & {
    followUp: boolean
  }
): Promise<unknown> {
  const { runtime, orchestrationMutation: mutation } = ctx
  return admitLocalWorkerStart({
    ...input,
    gate: capacityGateFor(runtime),
    exempt: input.followUp,
    peerCaller: ctx.orchestrationCaller?.kind === 'peer',
    onQueued: () => {
      if (mutation) {
        runtime.getOrchestrationDb().beginMutationReceipt(mutation)
      }
    }
  })
}

function workerLabel(params: WorkerStartCapacityParams, task?: TaskRow): string {
  const text = params.taskTitle ?? task?.task_title ?? params.spec ?? task?.spec ?? params.task
  const line = (text ?? 'worker').split('\n')[0]!.trim()
  return line.length > 80 ? `${line.slice(0, 77)}...` : line
}
