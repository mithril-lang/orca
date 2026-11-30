import { OrchestrationError } from '../orchestration-error'
import type { CapacityLane } from '../../../../shared/capacity/capacity-policy'

export function capacityClassFromStartOptions(startOptions: unknown): CapacityLane {
  if (!startOptions || typeof startOptions !== 'object' || Array.isArray(startOptions)) {
    return 'normal'
  }
  const value = 'capacityClass' in startOptions ? startOptions.capacityClass : undefined
  if (value === undefined) {
    return 'normal'
  }
  if (value === 'normal' || value === 'build_test') {
    return value
  }
  throw new OrchestrationError('invalid_capacity_class', 'Invalid worker capacity class.', {
    capacityClass: value
  })
}
