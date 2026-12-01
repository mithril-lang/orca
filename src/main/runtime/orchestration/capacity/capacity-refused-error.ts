import type { CapacityReason } from '../../../../shared/capacity/capacity-policy'

export const CAPACITY_EXHAUSTED_CODE = 'capacity_exhausted'

/** A refusal the caller can read: which limit, its current value and the limit itself. */
export class CapacityRefusedError extends Error {
  readonly code = CAPACITY_EXHAUSTED_CODE
  readonly data: { capacity: CapacityReason; effectsApplied: false }

  constructor(action: string, reason: CapacityReason, hint?: string | null) {
    super(
      `${action} refused by capacity admission: ${reason.message}. ${hint ?? 'Free capacity (or run `orca capacity status`) and retry.'}`
    )
    this.data = { capacity: reason, effectsApplied: false }
  }
}
