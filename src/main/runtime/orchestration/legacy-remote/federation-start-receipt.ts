import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import type { OrchestrationDb } from '../db/orchestration-db'
import { isFederationEffectUnknown } from './federation-effects'
import type { WorkerSetupReceipt } from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import type { OrchestrationWorkerLaunchReceipt } from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import type { WorkerStartFailure } from '../../rpc/methods/orchestration/worker/start/worker-start-failure-types'
import type { WorkerStartPreflightEvidence } from '../../rpc/methods/orchestration/worker/start/preflight/worker-start-preflight'
import { classifyWorkerStartFailure } from '../../rpc/methods/orchestration/worker/start/worker-start-failure-taxonomy'
import { OrchestrationError } from '../orchestration-error'

type FederatedAttachmentFailure = {
  failure?: WorkerStartFailure
  preflight?: WorkerStartPreflightEvidence
}

export function federatedAttachmentFailureData(data: unknown): FederatedAttachmentFailure {
  if (!isRecord(data)) {
    return {}
  }
  return {
    ...(isWorkerStartFailure(data.failure) ? { failure: data.failure } : {}),
    ...(isWorkerStartPreflight(data.preflight) ? { preflight: data.preflight } : {})
  }
}

function isWorkerStartFailure(value: unknown): value is WorkerStartFailure {
  return isRecord(value) && typeof value.class === 'string' && typeof value.reason === 'string'
}

function isWorkerStartPreflight(value: unknown): value is WorkerStartPreflightEvidence {
  return isRecord(value) && (value.status === 'passed' || value.status === 'failed')
}

export function failFederatedAttachmentWithReceipt(args: {
  db: OrchestrationDb
  dispatchId: string
  runtimeEpoch: string
  failedStage: string
  error: unknown
  setup: WorkerSetupReceipt
  launch: OrchestrationWorkerLaunchReceipt
}): unknown {
  const reason =
    formatTerminalStartFailure(args.error) ??
    (args.error instanceof Error ? args.error.message : String(args.error))
  const unknown = isFederationEffectUnknown(args.error, args.failedStage)
  const orchestration = args.error instanceof OrchestrationError ? args.error : null
  const preflight =
    orchestration?.code === 'worker_start_preflight_failed' &&
    isRecord(orchestration.data) &&
    isRecord(orchestration.data.preflight)
      ? orchestration.data.preflight
      : null
  const attachment = args.db.failRemoteAttachment(
    args.dispatchId,
    args.failedStage,
    reason,
    unknown
  )
  return {
    dispatchId: args.dispatchId,
    state: attachment.state === 'start_unknown' ? 'outcome_unknown' : attachment.state,
    stage: attachment.stage,
    runtimeEpoch: args.runtimeEpoch,
    failedStage: args.failedStage,
    lastError: reason,
    failure: classifyWorkerStartFailure(args.error, args.failedStage),
    ...(preflight ? { preflight } : {}),
    setup: args.setup,
    launch: args.launch,
    effects: JSON.parse(attachment.effects) as unknown[],
    residualResources: JSON.parse(attachment.residual_resources) as unknown[]
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
