import type { OrchestrationDb } from '../orchestration-db'
import type { ActiveWorkerCapacity, WorkerCapacityPolicy } from '../../capacity/worker-capacity-policy'
import { assertWorkerCapacityAvailable } from '../../capacity/worker-capacity-policy'
import type { WorkerCapacityClass } from '../orchestration-records'

/** Count inside the start's BEGIN IMMEDIATE so concurrent admissions serialize on one snapshot. */
export function readActiveWorkerCapacity(this: OrchestrationDb): ActiveWorkerCapacity {
  const rows = this.db
    .prepare(
      `SELECT capacity_class, COUNT(*) AS count
       FROM dispatch_contexts
       WHERE status IN ('pending', 'dispatched')
       GROUP BY capacity_class`
    )
    .all() as { capacity_class: WorkerCapacityClass; count: number }[]
  const active: ActiveWorkerCapacity = { normal: 0, build_test: 0 }
  for (const row of rows) {
    active[row.capacity_class] = Number(row.count)
  }
  return active
}

export function admitWorkerCapacity(
  this: OrchestrationDb,
  policy: WorkerCapacityPolicy | null,
  capacityClass: WorkerCapacityClass
): void {
  assertWorkerCapacityAvailable({
    policy,
    active: readActiveWorkerCapacity.call(this),
    capacityClass
  })
}

export type WorkerCapacityAdmissionMethods = {
  readActiveWorkerCapacity: typeof readActiveWorkerCapacity
  admitWorkerCapacity: typeof admitWorkerCapacity
}

export function attachWorkerCapacityAdmission(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    readActiveWorkerCapacity,
    admitWorkerCapacity
  })
}
