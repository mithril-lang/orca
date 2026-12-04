export const WORKER_START_FAILURE_CLASSES = [
  'preflight_refused',
  'capacity_deferred',
  'bootstrap_timeout',
  'session_state_refused',
  'post_launch_interrupted',
  'unclassified'
] as const

export type WorkerStartFailureClass = (typeof WORKER_START_FAILURE_CLASSES)[number]

export type WorkerStartFailureReason =
  | 'workspace_path_missing'
  | 'remote_unreadable'
  | 'base_ref_unresolved'
  | 'capacity_limit'
  | 'worktree_setup_resource_exhausted'
  | 'worktree_timeout'
  | 'conversation_open_elsewhere'
  | 'conversation_open_in_terminal'
  | 'prompt_already_held'
  | 'launch_folder_missing'
  | 'terminal_busy'
  | 'start_failed'
  | 'runtime_restarted'
  | 'unknown'

export type WorkerStartFailureRetry = 'same-worker' | 'organizer' | null

export type WorkerStartSessionEvidence = {
  code:
    | 'agent_session_conflict'
    | 'agent_session_ownership_unknown'
    | 'agent_session_operation_invalid'
  details?: { reason?: string }
}

export type WorkerStartFailure = {
  class: WorkerStartFailureClass
  reason: WorkerStartFailureReason
  stage: string
  effectsApplied: boolean
  resource?: 'disk' | 'memory' | 'worker' | 'live_session' | 'worktree_count'
  timeoutMs?: number
  session?: WorkerStartSessionEvidence
  retryOwner: WorkerStartFailureRetry
}
