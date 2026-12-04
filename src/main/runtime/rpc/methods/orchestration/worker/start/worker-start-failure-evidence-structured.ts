import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type {
  WorkerStartFailure,
  WorkerStartFailureClass,
  WorkerStartFailureReason,
  WorkerStartSessionEvidence
} from './worker-start-failure-types'

type StructuredFailureFact = Omit<WorkerStartFailure, 'stage' | 'effectsApplied'>

const FAILURE_CLASSES: ReadonlySet<string> = new Set([
  'preflight_refused',
  'capacity_deferred',
  'bootstrap_timeout',
  'session_state_refused',
  'post_launch_interrupted',
  'unclassified'
])
const FAILURE_REASONS: ReadonlySet<string> = new Set([
  'workspace_path_missing',
  'remote_unreadable',
  'base_ref_unresolved',
  'capacity_limit',
  'worktree_setup_resource_exhausted',
  'worktree_timeout',
  'conversation_open_elsewhere',
  'conversation_open_in_terminal',
  'prompt_already_held',
  'launch_folder_missing',
  'terminal_busy',
  'start_failed',
  'runtime_restarted',
  'unknown'
])
const FAILURE_RESOURCES: ReadonlySet<string> = new Set([
  'disk',
  'memory',
  'worker',
  'live_session',
  'worktree_count'
])

function isFailureClass(value: unknown): value is WorkerStartFailureClass {
  return typeof value === 'string' && FAILURE_CLASSES.has(value)
}

function isFailureReason(value: unknown): value is WorkerStartFailureReason {
  return typeof value === 'string' && FAILURE_REASONS.has(value)
}

function isFailureResource(value: unknown): value is NonNullable<WorkerStartFailure['resource']> {
  return typeof value === 'string' && FAILURE_RESOURCES.has(value)
}

export function structuredFailureFact(error: unknown): StructuredFailureFact | null {
  if (!(error instanceof OrchestrationError)) {
    return null
  }
  const data = error.data
  if (!isRecord(data) || !isRecord(data.failure)) {
    return null
  }
  const { class: failureClass, reason, retryOwner, resource, timeoutMs, session } = data.failure
  if (
    !isFailureClass(failureClass) ||
    !isFailureReason(reason) ||
    (retryOwner !== 'same-worker' && retryOwner !== 'organizer' && retryOwner !== null)
  ) {
    return null
  }
  return {
    class: failureClass,
    reason,
    retryOwner,
    ...(isFailureResource(resource) ? { resource } : {}),
    ...(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
    ...(isSessionEvidence(session) ? { session } : {})
  }
}

function isSessionEvidence(value: unknown): value is WorkerStartSessionEvidence {
  return (
    isRecord(value) &&
    (value.code === 'agent_session_conflict' ||
      value.code === 'agent_session_ownership_unknown' ||
      value.code === 'agent_session_operation_invalid') &&
    (value.details === undefined ||
      (isRecord(value.details) &&
        (value.details.reason === undefined || typeof value.details.reason === 'string')))
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
