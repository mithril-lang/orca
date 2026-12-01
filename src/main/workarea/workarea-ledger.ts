// The WorkArea lease ledger (Item 1372): one JSON object per line, shared with
// scripts/org_workarea.py, which folds it into who holds which work area. Orca only appends.
import { mkdir, open, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export const WORKAREA_DEFAULT_LEASE_HOURS = 168

export type WorkareaLinks = {
  pr: string | null
  linear: string | null
  item: number | null
  dispatch: string | null
}

export type WorkareaClaimRow = {
  event: 'claim'
  at: string
  path: string
  kind: 'git-worktree'
  bot: string | null
  host: string
  purpose: string
  links: WorkareaLinks
  leaseExpiresAt: number
  source: 'orca'
}

export type WorkareaReleaseReason = 'worktree-removed' | 'pr-merged' | 'pr-closed' | 'issue-done'

export type WorkareaReleaseRow = {
  event: 'release'
  at: string
  path: string
  reason: WorkareaReleaseReason
  epoch: number
  source: 'orca'
}

export type WorkareaLedgerRow = WorkareaClaimRow | WorkareaReleaseRow

export function workareaLedgerPath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  const override = env.WORKAREA_LEDGER?.trim()
  return override || path.join(home, '.orca', 'bots', 'shared', 'workarea', 'ledger.jsonl')
}

export function workareaClaimRow(
  input: {
    path: string
    bot: string | null
    host: string
    purpose: string
    links: WorkareaLinks
    leaseHours?: number
  },
  now: Date = new Date()
): WorkareaClaimRow {
  const leaseHours = input.leaseHours ?? WORKAREA_DEFAULT_LEASE_HOURS
  return {
    event: 'claim',
    at: ledgerTimestamp(now),
    path: input.path,
    kind: 'git-worktree',
    bot: input.bot,
    host: input.host,
    purpose: input.purpose,
    links: input.links,
    leaseExpiresAt: Math.floor(now.getTime() / 1000) + leaseHours * 3600,
    source: 'orca'
  }
}

export function workareaReleaseRow(
  workareaPath: string,
  reason: WorkareaReleaseReason,
  now: Date = new Date()
): WorkareaReleaseRow {
  return {
    event: 'release',
    at: ledgerTimestamp(now),
    path: workareaPath,
    reason,
    epoch: Math.floor(now.getTime() / 1000),
    source: 'orca'
  }
}

/** `2026-12-01T11:51:03+0900`, the shape org_workarea.py writes, so both sort and parse alike. */
export function ledgerTimestamp(now: Date): string {
  const pad = (value: number) => String(Math.abs(value)).padStart(2, '0')
  const offset = -now.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}` +
    `${sign}${pad(Math.trunc(offset / 60))}${pad(offset % 60)}`
  )
}

/**
 * One O_APPEND write of one whole line: concurrent writers (other Orca processes, org_workarea.py)
 * never interleave inside it, and existing lines are never rewritten or reordered.
 */
export async function appendWorkareaLedgerRow(file: string, row: WorkareaLedgerRow): Promise<void> {
  const line = Buffer.from(`${JSON.stringify(row)}\n`, 'utf8')
  await mkdir(path.dirname(file), { recursive: true })
  const handle = await open(file, 'a')
  try {
    const { bytesWritten } = await handle.write(line, 0, line.length)
    if (bytesWritten !== line.length) {
      throw new Error(`workarea ledger: short write (${bytesWritten}/${line.length} bytes)`)
    }
  } finally {
    await handle.close()
  }
}

/** A claimed work area whose newest row is still its claim (no release or reclaim since). */
export type ActiveWorkareaClaim = Pick<WorkareaClaimRow, 'path' | 'links'>

/** Folds every row, from any writer, into the claims still active; unreadable lines are skipped. */
export async function readActiveWorkareaClaims(file: string): Promise<ActiveWorkareaClaim[]> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return []
  }
  const active = new Map<string, ActiveWorkareaClaim>()
  for (const line of text.split('\n')) {
    const row = parseRow(line)
    if (!row) {
      continue
    }
    if (row.event === 'claim') {
      active.set(row.path, { path: row.path, links: normalizeLinks(row.links) })
    } else if (row.event === 'release' || row.event === 'reclaimed') {
      active.delete(row.path)
    }
  }
  return [...active.values()]
}

function parseRow(line: string): { event: string; path: string; links?: unknown } | null {
  if (!line.trim()) {
    return null
  }
  try {
    const value: unknown = JSON.parse(line)
    if (
      typeof value === 'object' &&
      value !== null &&
      'event' in value &&
      typeof value.event === 'string' &&
      'path' in value &&
      typeof value.path === 'string'
    ) {
      return {
        event: value.event,
        path: value.path,
        links: 'links' in value ? value.links : undefined
      }
    }
  } catch {
    // A torn or foreign line must not hide the rest of the ledger.
  }
  return null
}

function normalizeLinks(value: unknown): WorkareaLinks {
  const record = typeof value === 'object' && value !== null ? value : {}
  const read = (key: string): unknown => (key in record ? Reflect.get(record, key) : null)
  const pr = read('pr')
  const linear = read('linear')
  const item = read('item')
  const dispatch = read('dispatch')
  return {
    pr: typeof pr === 'string' ? pr : null,
    linear: typeof linear === 'string' ? linear : null,
    item:
      typeof item === 'number'
        ? item
        : typeof item === 'string' && /^\d+$/.test(item)
          ? Number(item)
          : null,
    dispatch: typeof dispatch === 'string' ? dispatch : null
  }
}
