import { stopHelperAfterStart } from './worker-stop'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { z } from 'zod'
import type { RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { startFederatedWorker } from '../../../../orchestration/legacy-remote-home/federated-worker-start'
import { startLocalWorker } from './start/local-worker-start'
import type { WorkerFollowUp } from './follow-up/worker-follow-up-placement'
import { withWorkerStartNext } from '../receipt-next'
import {
  decideWorkerStartMode,
  readWorkerStartModeSettings
} from '../structured-workers/orchestration-worker-start-mode'
import { WorkerStartParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { resolveWorkerStartReadinessTimeoutMs } from '../../../../../../shared/orchestration/orchestration-timing-budgets'
import { checkedWorkerOrigin } from '../../bots-items-worker-origin'
import { admitLocalWorkerStart } from './start/admission/worker-start-capacity'
import { capacityGateFor } from '../../../../orchestration/capacity/runtime-capacity-gate'
import { preflightWorkerStart } from './start/preflight/worker-start-preflight'
import { admitWorkerStartPreflight } from './start/preflight/worker-start-preflight-admission'
import { prepareWorkerStart } from './start/preflight/worker-start-prepare'
export { prepareWorkerStart } from './start/preflight/worker-start-prepare'

type WorkerStartContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationMutation' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
> &
  Pick<RpcContext, 'admissionRunner'>

export const ORCHESTRATION_WORKER_START_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerStart',
    access: {
      kind: 'writes',
      caller: 'from',
      server: 'on',
      targets: {
        task: 'task',
        parent: 'task',
        deps: 'task',
        run: 'run',
        retryOf: 'dispatch',
        terminal: 'worker',
        adoptTaskId: 'task'
      }
    },
    requires: ['accounts'],
    permission: 'workspace',
    params: WorkerStartParams,
    handler: async (params, ctx) => startWorker(params, ctx)
  })
]

/** worker-start, and a follow-up sent to a finished worker, which is worker-start run for the sender. */
export async function startWorker(
  startParams: z.infer<typeof WorkerStartParams>,
  ctx: WorkerStartContext,
  startFollowUp?: WorkerFollowUp
): Promise<unknown> {
  const { runtime, orchestrationMutation, orchestrationCaller } = ctx
  if (startParams.origin !== undefined && startParams.on) {
    throw new OrchestrationError(
      'invalid_argument',
      'worker-start --item starts workers on this computer, where the item is. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const checked =
    startParams.origin !== undefined
      ? await checkedWorkerOrigin(startParams.origin, ctx)
      : undefined
  const prepared = await prepareWorkerStart(
    checked ? { ...startParams, origin: checked.origin } : startParams,
    ctx,
    startFollowUp
  )
  const { params, followUp, coordinator, bindRun, helperCreator, taskDeps, existingTask, withRun } =
    prepared
  const db = runtime.getOrchestrationDb()
  const preflight = await preflightWorkerStart({
    runtime,
    coordinatorWorkspaceId:
      orchestrationCaller && 'workspaceId' in orchestrationCaller
        ? orchestrationCaller.workspaceId
        : undefined,
    caller: orchestrationCaller,
    from: params.from,
    params
  })
  const admission = await admitWorkerStartPreflight({
    runtime,
    params,
    caller:
      orchestrationCaller && 'workspaceId' in orchestrationCaller ? orchestrationCaller : null,
    admissionRunner: ctx.admissionRunner,
    preflight
  })
  const mode = decideWorkerStartMode({
    params,
    settings: readWorkerStartModeSettings(runtime)
  })
  if (params.on) {
    // Remote workers are terminal-only; carry the mode receipt to explain structured-preference fallback.
    const receipt = await startFederatedWorker({
      params,
      runtime,
      db,
      bindRunId: () => bindRun().run.id,
      task: existingTask,
      taskDeps,
      orchestrationMutation,
      callerSession: orchestrationCaller
    })
    await stopHelperAfterStart(runtime, receipt, orchestrationMutation)
    const evaluated =
      receipt && typeof receipt === 'object' ? withRun({ ...receipt, mode }) : receipt
    return evaluated && typeof evaluated === 'object'
      ? { ...evaluated, preflight, admission }
      : evaluated
  }
  const start = async (queued: boolean, counted: () => void): Promise<unknown> => {
    // The queued receipt already answered this request ID; the later start is a new mutation.
    const mutation = queued ? undefined : orchestrationMutation
    const receipt = await startLocalWorker({
      params: { ...params, timeoutMs: resolveWorkerStartReadinessTimeoutMs(params.timeoutMs) },
      runtime,
      db,
      bindRun: () => bindRun().run,
      taskDeps,
      coordinator,
      callerSession: orchestrationCaller,
      existingTask,
      orchestrationMutation: mutation,
      mode,
      helperCreator,
      followUp,
      onDispatchCreated: counted
    })
    await stopHelperAfterStart(runtime, receipt, mutation)
    const started = withRun(withWorkerStartNext(receipt))
    return started && typeof started === 'object'
      ? {
          ...(checked ? { ...started, linkedItem: checked.linkedItem } : started),
          preflight,
          admission
        }
      : started
  }
  const admitted = await admitLocalWorkerStart({
    gate: capacityGateFor(runtime),
    params,
    existingTask,
    // A follow-up continues work that already held a slot; it is never queued behind new work.
    exempt: Boolean(followUp),
    peerCaller: orchestrationCaller?.kind === 'peer',
    start,
    // worker-start receipts are written with the Dispatch; a queued start has none yet.
    onQueued: () => {
      if (orchestrationMutation) {
        db.beginMutationReceipt(orchestrationMutation)
      }
    }
  })
  return admitted.value && typeof admitted.value === 'object'
    ? {
        ...admitted.value,
        preflight,
        admission,
        capacity: admitted.capacity
      }
    : admitted.value
}
