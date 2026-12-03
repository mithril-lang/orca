// A done item's worktree leases are released in the WorkArea ledger; deleting them is reclaim's job.
import { noteWorkareaItemDone } from '../workarea/workarea-lease-wiring'
import type { BotItemsOp, BotItemsRemote } from './bot-items-ops'
import type { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import { trackDispatchLinks, type TrackedBotItems } from './bot-item-dispatch-link-refs'

export type { TrackedBotItems }

const STATUS_WRITE_OPS: ReadonlySet<BotItemsOp> = new Set<BotItemsOp>([
  'close',
  'set',
  'ownerStatus'
])

/** The profile's item store at `path`, releasing leases of items its writes move to done. */
export function trackItemsReleasingDone(
  db: Pick<BotsDbWorkerClient, 'items'>,
  path: string,
  store: () => BotItemsRemote
): TrackedBotItems {
  return trackDispatchLinks(
    (around) => db.items(path, around),
    (op, result) => releaseDoneItemWorkareas(store, op, result, warnRelease)
  )
}

function warnRelease(error: unknown): void {
  console.warn("[bots] items: releasing a done item's WorkArea leases failed", error)
}

/** Hears a store write; an item it moved to done releases leases by its number and Dispatches. */
export function releaseDoneItemWorkareas(
  store: () => BotItemsRemote,
  op: BotItemsOp,
  result: unknown,
  warn: (error: unknown) => void
): void {
  const uids = STATUS_WRITE_OPS.has(op) ? writtenItemUids(result) : []
  if (uids.length > 0) {
    void releaseDone(store(), uids).catch(warn)
  }
}

async function releaseDone(store: BotItemsRemote, uids: readonly string[]): Promise<void> {
  for (const uid of new Set(uids)) {
    const item = await store.get(uid)
    if (item?.status !== 'done') {
      continue
    }
    const links = await store.links(uid)
    await noteWorkareaItemDone(
      item.number,
      links.flatMap((link) => (link.kind === 'dispatch' ? [link.ref] : []))
    )
  }
}

/** `{ uid }` from close/set, `{ items: [{ uid }] }` from ownerStatus. */
function writtenItemUids(result: unknown): string[] {
  if (typeof result !== 'object' || result === null) {
    return []
  }
  if ('uid' in result && typeof result.uid === 'string') {
    return [result.uid]
  }
  if ('items' in result && Array.isArray(result.items)) {
    return result.items.flatMap((entry: unknown) =>
      typeof entry === 'object' && entry !== null && 'uid' in entry && typeof entry.uid === 'string'
        ? [entry.uid]
        : []
    )
  }
  return []
}
