import type { OrchestrationDb } from '../orchestration-db'
import type { CapacityLane } from '../../../../../shared/capacity/capacity-policy'

/** Workers running on this host: live Dispatches, minus those placed on a paired server. */
export function readActiveWorkerCapacity(this: OrchestrationDb): Record<CapacityLane, number> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly capacity_class (CHECK-constrained lane) and COUNT(*).
  const rows = this.db
    .prepare(
      `SELECT dc.capacity_class AS capacity_class, COUNT(*) AS count
       FROM dispatch_contexts dc
       WHERE dc.status IN ('pending', 'dispatched')
         AND NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = dc.id)
       GROUP BY dc.capacity_class`
    )
    .all() as { capacity_class: CapacityLane; count: number }[]
  const active: Record<CapacityLane, number> = { normal: 0, build_test: 0 }
  for (const row of rows) {
    active[row.capacity_class] = Number(row.count)
  }
  return active
}

export type WorkerCapacityAdmissionMethods = {
  readActiveWorkerCapacity: typeof readActiveWorkerCapacity
}

export function attachWorkerCapacityAdmission(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { readActiveWorkerCapacity })
}
