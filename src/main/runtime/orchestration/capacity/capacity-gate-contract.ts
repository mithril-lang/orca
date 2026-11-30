import type {
  CapacityAdmissionSettings,
  CapacityLane,
  CapacityReason,
  CapacityRequest
} from '../../../../shared/capacity/capacity-policy'

/** What the gate reads from its host; every count may be unknown (undefined). */
export type CapacityGateHost = {
  settings(): { capacityAdmission?: CapacityAdmissionSettings; workspaceDir?: string } | null
  activeWorkers(): Record<CapacityLane, number> | undefined
  activeBotTurns(): number | undefined
  sessions(idleMinutes: number | null): Promise<{ live: number; idle: number } | undefined>
  liveWorktrees(): Promise<number | undefined>
}

export type QueuedKind = 'worker' | 'bot_turn'

export type QueuedRequest = Extract<CapacityRequest, { kind: QueuedKind }>

export type CapacityQueueEntryView = {
  id: string
  kind: QueuedKind
  label: string
  enqueuedAt: number
  position: number
  reason: CapacityReason
}

export type CapacityQueuedReceipt = {
  status: 'queued'
  queue: { id: string; position: number; kind: QueuedKind }
  reason: CapacityReason
  message: string
}

export type QueuedEntry = {
  id: string
  request: QueuedRequest
  label: string
  enqueuedAt: number
  reason: CapacityReason
  start: () => void
}

export type CapacityObservation = {
  at: number
  kind: CapacityRequest['kind']
  label: string
  reason: CapacityReason
}

export type CapacityFailure = {
  at: number
  id: string
  kind: QueuedKind
  label: string
  error: string
}

export type QueueKey = 'worker:normal' | 'worker:build_test' | 'bot_turn'

export const QUEUE_KEYS: readonly QueueKey[] = ['worker:normal', 'worker:build_test', 'bot_turn']

export function queueKey(request: QueuedRequest): QueueKey {
  return request.kind === 'worker' ? `worker:${request.lane}` : 'bot_turn'
}

export function queuedReceipt(entry: QueuedEntry, position: number): CapacityQueuedReceipt {
  return {
    status: 'queued',
    queue: { id: entry.id, position, kind: entry.request.kind },
    reason: entry.reason,
    message: `queued: ${entry.reason.message}. It starts automatically when capacity frees (position ${position}); nothing was started yet.`
  }
}
