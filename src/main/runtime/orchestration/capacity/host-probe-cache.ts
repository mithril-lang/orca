import type { HostSnapshot } from '../../../../shared/capacity/capacity-policy'

/** Slow host metrics: disk, memory and the session and worktree scans. Counts stay live. */
export type ProbedMetrics = Omit<HostSnapshot, 'activeWorkers' | 'activeBotTurns'>

export type ProbeCacheTiming = {
  /** Older than this, a read starts a background refresh but still uses the value. */
  freshMs: number
  /** Older than this, the value is not used: the metrics read as unknown. */
  staleMs: number
}

export const DEFAULT_PROBE_TIMING: ProbeCacheTiming = { freshMs: 45_000, staleMs: 300_000 }

/**
 * The request path reads the last probe result and never waits for a probe. Refreshes run in
 * the background, one at a time, when a read finds the value old or a caller asks for one.
 */
export class HostProbeCache {
  private value: { at: number; key: string; metrics: ProbedMetrics } | null = null
  private inFlight: { key: string; done: Promise<void> } | null = null

  constructor(
    private readonly probe: (key: string) => Promise<ProbedMetrics>,
    private readonly onRefreshed: () => void,
    private readonly timing: ProbeCacheTiming = DEFAULT_PROBE_TIMING
  ) {}

  /** The last result for `key`, or null when it is missing or stale; never awaits a probe. */
  read(key: string): ProbedMetrics | null {
    const value = this.value?.key === key ? this.value : null
    const age = value ? Date.now() - value.at : Number.POSITIVE_INFINITY
    if (age > this.timing.freshMs) {
      void this.refresh(key)
    }
    return value && age <= this.timing.staleMs ? value.metrics : null
  }

  ageMs(key: string): number | null {
    return this.value?.key === key ? Date.now() - this.value.at : null
  }

  /** Bounded by the probe's own per-metric timeouts. */
  refresh(key: string): Promise<void> {
    if (this.inFlight?.key === key) {
      return this.inFlight.done
    }
    const done = this.probe(key)
      .then((metrics) => {
        this.value = { at: Date.now(), key, metrics }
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
