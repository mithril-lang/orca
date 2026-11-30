import type { HostSnapshot } from '../../../../shared/capacity/capacity-policy'

/** Slow host metrics: disk, memory and the session and worktree scans. Counts stay live. */
export type ProbedMetrics = Omit<HostSnapshot, 'activeWorkers' | 'activeBotTurns'>

export type ProbeCacheTiming = {
  /** Older than this, a read starts a background refresh but still uses the value. */
  freshMs: number
  /** A metric not re-read for this long is unknown, so a dead probe cannot pin a value. */
  staleMs: number
}

export const DEFAULT_PROBE_TIMING: ProbeCacheTiming = { freshMs: 45_000, staleMs: 30 * 60_000 }

type Field =
  | 'internalFreeGb'
  | 'worktreeFreeGb'
  | 'worktreeVolumeFreePct'
  | 'swapUsedGb'
  | 'memoryHeadroomGb'
  | 'cpuThrottledPct'
  | 'liveSessions'
  | 'idleSessions'
  | 'liveWorktrees'

const FIELDS: readonly Field[] = [
  'internalFreeGb',
  'worktreeFreeGb',
  'worktreeVolumeFreePct',
  'swapUsedGb',
  'memoryHeadroomGb',
  'cpuThrottledPct',
  'liveSessions',
  'idleSessions',
  'liveWorktrees'
]

// These depend on the probe key (worktree volume path, idle minutes); the rest survive a policy change.
const KEYED_FIELDS: ReadonlySet<Field> = new Set([
  'worktreeFreeGb',
  'worktreeVolumeFreePct',
  'idleSessions'
])

function fieldsOf(metrics: ProbedMetrics): Partial<Record<Field, number>> {
  return {
    internalFreeGb: metrics.freeDiskGb?.internal,
    worktreeFreeGb: metrics.freeDiskGb?.worktreeVolume,
    worktreeVolumeFreePct: metrics.worktreeVolumeFreePct,
    swapUsedGb: metrics.swapUsedGb,
    memoryHeadroomGb: metrics.memoryHeadroomGb,
    cpuThrottledPct: metrics.cpuThrottledPct,
    liveSessions: metrics.liveSessions,
    idleSessions: metrics.idleSessions,
    liveWorktrees: metrics.liveWorktrees
  }
}

/**
 * The request path reads the last good value of each metric and never waits for a probe. A
 * probe that times out leaves that metric's previous value in place until it goes stale.
 */
export class HostProbeCache {
  private readonly fields = new Map<Field, { value: number; at: number; key: string }>()
  private lastProbe: { key: string; at: number } | null = null
  private inFlight: { key: string; done: Promise<void> } | null = null

  constructor(
    private readonly probe: (key: string) => Promise<ProbedMetrics>,
    private readonly onRefreshed: () => void,
    private readonly timing: ProbeCacheTiming = DEFAULT_PROBE_TIMING
  ) {}

  /** The last good values usable for `key`, or null when none are; never awaits a probe. */
  read(key: string): ProbedMetrics | null {
    const last = this.lastProbe?.key === key ? this.lastProbe.at : Number.NEGATIVE_INFINITY
    if (Date.now() - last > this.timing.freshMs) {
      void this.refresh(key)
    }
    const value = (field: Field): number | undefined => {
      const entry = this.fields.get(field)
      const usable =
        entry &&
        Date.now() - entry.at <= this.timing.staleMs &&
        (!KEYED_FIELDS.has(field) || entry.key === key)
      return usable ? entry.value : undefined
    }
    const metrics: ProbedMetrics = {
      freeDiskGb: { internal: value('internalFreeGb'), worktreeVolume: value('worktreeFreeGb') },
      worktreeVolumeFreePct: value('worktreeVolumeFreePct'),
      swapUsedGb: value('swapUsedGb'),
      memoryHeadroomGb: value('memoryHeadroomGb'),
      cpuThrottledPct: value('cpuThrottledPct'),
      liveSessions: value('liveSessions'),
      idleSessions: value('idleSessions'),
      liveWorktrees: value('liveWorktrees')
    }
    return Object.values(fieldsOf(metrics)).some((entry) => entry !== undefined) ? metrics : null
  }

  ageMs(key: string): number | null {
    return this.lastProbe?.key === key ? Date.now() - this.lastProbe.at : null
  }

  /** Bounded by the probe's own per-metric timeouts. */
  refresh(key: string): Promise<void> {
    if (this.inFlight?.key === key) {
      return this.inFlight.done
    }
    const done = this.probe(key)
      .then((metrics) => {
        const at = Date.now()
        const values = fieldsOf(metrics)
        for (const field of FIELDS) {
          const value = values[field]
          if (value !== undefined) {
            this.fields.set(field, { value, at, key })
          }
        }
        this.lastProbe = { key, at }
      })
      .catch((error: unknown) => console.warn('[capacity] host probe failed', error))
      .finally(() => {
        if (this.inFlight?.done === done) {
          this.inFlight = null
        }
        this.onRefreshed()
      })
    this.inFlight = { key, done }
    return done
  }
}
