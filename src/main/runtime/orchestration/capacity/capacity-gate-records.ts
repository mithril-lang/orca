import type { CapacityReason, CapacityRequest } from '../../../../shared/capacity/capacity-policy'
import type { CapacityFailure, CapacityObservation, QueuedEntry } from './capacity-gate-contract'

const OBSERVATION_LIMIT = 50
const FAILURE_LIMIT = 20

/** What `orca capacity status` reports beside the queue: observe-mode would-be denials and failed queued starts. */
export class CapacityGateRecords {
  private readonly observed: CapacityObservation[] = []
  private readonly failed: CapacityFailure[] = []

  observe(kind: CapacityRequest['kind'], label: string, reason: CapacityReason): void {
    this.observed.unshift({ at: Date.now(), kind, label, reason })
    this.observed.length = Math.min(this.observed.length, OBSERVATION_LIMIT)
    console.info(
      `[capacity] observe: would queue ${kind} "${label}": ${reason.message}; admitted (mode observe)`
    )
  }

  fail(entry: QueuedEntry, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    const kind = entry.request.kind
    this.failed.unshift({ at: Date.now(), id: entry.id, kind, label: entry.label, error: message })
    this.failed.length = Math.min(this.failed.length, FAILURE_LIMIT)
    console.error(
      `[capacity] queued ${kind} "${entry.label}" (${entry.id}) failed to start: ${message}`
    )
  }

  observations(): CapacityObservation[] {
    return [...this.observed]
  }

  failures(): CapacityFailure[] {
    return [...this.failed]
  }
}
