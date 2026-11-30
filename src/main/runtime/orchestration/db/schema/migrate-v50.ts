import type { OrchestrationDb } from '../orchestration-db'

/** Persist the admission class on the Task and the Dispatch that consumed a capacity slot. */
export function migrateV50(this: OrchestrationDb, current: number): void {
  if (current >= 50) {
    return
  }
  if (!this.hasColumn('tasks', 'capacity_class')) {
    this.db.exec("ALTER TABLE tasks ADD COLUMN capacity_class TEXT NOT NULL DEFAULT 'normal'")
  }
  if (!this.hasColumn('dispatch_contexts', 'capacity_class')) {
    this.db.exec(
      "ALTER TABLE dispatch_contexts ADD COLUMN capacity_class TEXT NOT NULL DEFAULT 'normal'"
    )
  }
  this.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tasks_active_capacity
      ON tasks(capacity_class) WHERE status = 'dispatched';
    CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_active_capacity
      ON dispatch_contexts(capacity_class, created_at) WHERE status IN ('pending', 'dispatched');
  `)
}
