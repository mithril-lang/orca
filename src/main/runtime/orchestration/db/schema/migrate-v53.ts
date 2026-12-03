import type { OrchestrationDb } from '../orchestration-db'

/** Persist the capacity lane on the Dispatch that holds a worker slot. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  if (!this.hasColumn('dispatch_contexts', 'capacity_class')) {
    this.db.exec(
      "ALTER TABLE dispatch_contexts ADD COLUMN capacity_class TEXT NOT NULL DEFAULT 'normal' CHECK(capacity_class IN ('normal', 'build_test'))"
    )
  }
  this.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_active_capacity
      ON dispatch_contexts(capacity_class) WHERE status IN ('pending', 'dispatched');
  `)
}
