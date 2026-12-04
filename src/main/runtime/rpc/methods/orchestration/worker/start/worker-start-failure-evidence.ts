import { GitCommandTimeoutError } from '../../../../../../../shared/git/commands/git-command-timeout'
import { isAgentSessionRefusalError } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { readAgentSessionRefusalDetails } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-details'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type {
  WorkerStartFailure,
  WorkerStartFailureReason,
  WorkerStartSessionEvidence
} from './worker-start-failure-types'
import { structuredFailureFact } from './worker-start-failure-evidence-structured'

type FailureFact = Omit<WorkerStartFailure, 'stage' | 'effectsApplied'>

const RESOURCE_BY_LIMIT: Record<string, NonNullable<WorkerStartFailure['resource']>> = {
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

const SESSION_REASONS = new Set([
  'conversationOpenElsewhere',
  'conversationOpenInTerminal',
  'conversationHeldElsewhere',
  'promptAlreadyResolved',
  'promptHeld',
  'launchFolderMissing'
])

export function classifyFailureFact(error: unknown, stage: string): FailureFact {
  const orchestration = error instanceof OrchestrationError ? error : null
  if (orchestration?.code === 'worker_start_preflight_failed') {
    return preflightFact(orchestration.data)
  }
  const structured = structuredFailureFact(error)
  if (structured) {
    return structured
  }
  const capacity = capacityFact(orchestration)
  if (capacity) {
    return capacity
  }
  const session = sessionFact(error, orchestration)
  if (session) {
    return session
  }
  if (resourceExhaustionFact(error, stage)) {
    return {
      class: 'capacity_deferred',
      reason: 'worktree_setup_resource_exhausted',
      retryOwner: 'organizer'
    }
  }
  if (stage === 'worktree_create' && errorCode(error) === 'ENOENT') {
    return {
      class: 'preflight_refused',
      reason: 'workspace_path_missing',
      retryOwner: 'same-worker'
    }
  }
  if (stage === 'worktree_create' && error instanceof GitCommandTimeoutError) {
    return {
      class: 'bootstrap_timeout',
      reason: 'worktree_timeout',
      timeoutMs: error.timeoutMs,
      retryOwner: 'organizer'
    }
  }
  if (
    stage === 'worktree_create' &&
    /worktree.*(?:timed?\s*out|took longer than)/i.test(message(error))
  ) {
    return { class: 'bootstrap_timeout', reason: 'worktree_timeout', retryOwner: 'organizer' }
  }
  const postLaunch = postLaunchFact(error, stage)
  if (postLaunch) {
    return postLaunch
  }
  return { class: 'unclassified', reason: 'unknown', retryOwner: null }
}

function preflightFact(data: unknown): FailureFact {
  const reason = preflightReason(data)
  return {
    class: 'preflight_refused',
    reason: reason ?? 'workspace_path_missing',
    retryOwner: 'same-worker'
  }
}

function preflightReason(data: unknown): WorkerStartFailureReason | null {
  if (!isRecord(data) || data.effectsApplied !== false || !isRecord(data.preflight)) {
    return null
  }
  if (data.preflight.status !== 'failed') {
    return null
  }
  const reason = data.preflight.reason
  return reason === 'workspace_path_missing' ||
    reason === 'remote_unreadable' ||
    reason === 'base_ref_unresolved'
    ? reason
    : null
}

function capacityFact(error: OrchestrationError | null): FailureFact | null {
  if (!error) {
    return null
  }
  if (
    error.code === 'admission_refused' &&
    isRecord(error.data) &&
    isRecord(error.data.admission)
  ) {
    return { class: 'capacity_deferred', reason: 'capacity_limit', retryOwner: 'organizer' }
  }
  if (
    error.code !== 'capacity_exhausted' ||
    !isRecord(error.data) ||
    !isRecord(error.data.capacity)
  ) {
    return null
  }
  const limit = error.data.capacity.limit
  return {
    class: 'capacity_deferred',
    reason: 'capacity_limit',
    ...(typeof limit === 'string' && `${limit}` in RESOURCE_BY_LIMIT
      ? { resource: RESOURCE_BY_LIMIT[limit] }
      : {}),
    retryOwner: 'organizer'
  }
}

function sessionFact(error: unknown, orchestration: OrchestrationError | null): FailureFact | null {
  if (orchestration?.code === 'terminal_busy') {
    return {
      class: 'session_state_refused',
      reason: 'terminal_busy',
      retryOwner: 'same-worker'
    }
  }
  if (isAgentSessionRefusalError(error)) {
    return sessionReasonFact(sessionEvidence(error.refusal))
  }
  const candidate = isRecord(error) ? error : null
  if (
    candidate?.name === 'AgentSessionPreSpawnError' &&
    candidate.reason === 'launchFolderMissing'
  ) {
    return sessionReasonFact({
      code: 'agent_session_operation_invalid',
      details: { reason: 'launchFolderMissing' }
    })
  }
  const refusal = readSessionRefusal(candidate?.refusal)
  if (refusal) {
    return sessionReasonFact(refusal)
  }
  return inferredSessionReason(error)
}

function inferredSessionReason(error: unknown): FailureFact | null {
  const reason = errorReason(error)
  if (reason === 'launchFolderMissing') {
    return {
      class: 'session_state_refused',
      reason: 'launch_folder_missing',
      retryOwner: 'same-worker'
    }
  }
  if (reason === 'conversationOpenElsewhere' || reason === 'conversationHeldElsewhere') {
    return {
      class: 'session_state_refused',
      reason: 'conversation_open_elsewhere',
      retryOwner: 'same-worker'
    }
  }
  if (reason === 'conversationOpenInTerminal') {
    return {
      class: 'session_state_refused',
      reason: 'conversation_open_in_terminal',
      retryOwner: 'same-worker'
    }
  }
  if (reason === 'promptAlreadyResolved' || reason === 'promptHeld') {
    return {
      class: 'session_state_refused',
      reason: 'prompt_already_held',
      retryOwner: 'same-worker'
    }
  }
  return null
}

function sessionReasonFact(refusal: WorkerStartSessionEvidence): FailureFact | null {
  const reason = refusal.details?.reason
  if (!reason || !SESSION_REASONS.has(reason)) {
    return null
  }
  return {
    class: 'session_state_refused',
    reason:
      reason === 'launchFolderMissing'
        ? 'launch_folder_missing'
        : reason === 'conversationOpenElsewhere' || reason === 'conversationHeldElsewhere'
          ? 'conversation_open_elsewhere'
          : reason === 'conversationOpenInTerminal'
            ? 'conversation_open_in_terminal'
            : 'prompt_already_held',
    session: refusal,
    retryOwner: 'same-worker'
  }
}

function readSessionRefusal(value: unknown): WorkerStartSessionEvidence | null {
  if (!isRecord(value) || typeof value.code !== 'string') {
    return null
  }
  const details = readReason(value.details)
  return sessionEvidence({ code: value.code, ...(details ? { details } : {}) })
}

function readReason(value: unknown): { reason?: string } | undefined {
  if (!isRecord(value) || typeof value.reason !== 'string') {
    return undefined
  }
  const details = readAgentSessionRefusalDetails('agent_session_operation_invalid', value)
  return details?.reason ? { reason: details.reason } : undefined
}

function sessionEvidence(refusal: {
  code: string
  details?: { reason?: string }
}): WorkerStartSessionEvidence {
  switch (refusal.code) {
    case 'agent_session_conflict':
    case 'agent_session_ownership_unknown':
    case 'agent_session_operation_invalid':
      return refusal.details
        ? { code: refusal.code, details: refusal.details }
        : { code: refusal.code }
    default:
      return { code: 'agent_session_operation_invalid' }
  }
}

function resourceExhaustionFact(error: unknown, stage: string): boolean {
  if (stage !== 'setup_start' && stage !== 'worktree_create' && stage !== 'terminal_create') {
    return false
  }
  return /(?:reset\s+signal\s+9|signal[\s:]+9|SIGKILL|killed\s+by\s+signal\s*9|out\s+of\s+(?:memory|resources)|ENOMEM|ENOSPC)/i.test(
    message(error)
  )
}

function postLaunchFact(error: unknown, stage: string): FailureFact | null {
  if (stage === 'agent_readiness' || stage === 'dispatch_input' || stage === 'turn_observation') {
    return { class: 'post_launch_interrupted', reason: 'start_failed', retryOwner: 'same-worker' }
  }
  if (error instanceof OrchestrationError && error.code === 'worker_start_outcome_unknown') {
    return { class: 'post_launch_interrupted', reason: 'start_failed', retryOwner: 'same-worker' }
  }
  const text = message(error)
  if (/runtime restarted|restarted before|host restarted/i.test(text)) {
    return {
      class: 'post_launch_interrupted',
      reason: 'runtime_restarted',
      retryOwner: 'same-worker'
    }
  }
  return /(?:startFailed|process (?:could not|couldn't) start|spawn.*(?:ENOENT|EACCES))/i.test(text)
    ? { class: 'post_launch_interrupted', reason: 'start_failed', retryOwner: 'same-worker' }
    : null
}

function errorReason(error: unknown): string | null {
  if (!isRecord(error)) {
    return null
  }
  return typeof error.reason === 'string' ? error.reason : null
}

function errorCode(error: unknown): string | null {
  if (!isRecord(error)) {
    return null
  }
  return typeof error.code === 'string' ? error.code : null
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
