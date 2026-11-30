import type { CapacityPolicy } from '../../../../shared/capacity/capacity-policy'
import { readHostResourceMetrics, withTimeout, type ProbeOnce } from './host-capacity-metrics'
import type { CapacityGateHost } from './capacity-gate-contract'
import type { ProbedMetrics } from './host-probe-cache'

/** What a probe depends on; a change only invalidates the metrics that depend on it. */
export function probeKey(policy: CapacityPolicy): string {
  return `${policy.idleSessionMinutes ?? ''}|${policy.worktreeVolumePath ?? ''}`
}

/**
 * At most one call per metric source is in flight. A hung statfs or scan is never started
 * again while it hangs, so it holds one libuv thread at most; until it settles the metric reads
 * as unknown (or its last good value).
 */
export class ProbeFlights {
  private readonly pending = new Map<string, Promise<unknown>>()

  constructor(private readonly timeoutMs: number) {}

  once: ProbeOnce = <T>(name: string, start: () => Promise<T>): Promise<T | undefined> => {
    const running = this.pending.get(name)
    if (running) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a name is only ever started by one reader, so its promise carries that reader's T.
      return withTimeout(running as Promise<T>, this.timeoutMs)
    }
    const call = start().finally(() => this.pending.delete(name))
    this.pending.set(name, call)
    return withTimeout(call, this.timeoutMs)
  }

  inFlight(): number {
    return this.pending.size
  }
}

/** Every probe is time-boxed, so a hung mount or scan reads as unknown instead of waiting. */
export async function probeHostMetrics(input: {
  host: CapacityGateHost
  platform: NodeJS.Platform
  key: string
  flights: ProbeFlights
}): Promise<ProbedMetrics> {
  const separator = input.key.indexOf('|')
  const idle = input.key.slice(0, separator)
  const worktreeVolumePath = input.key.slice(separator + 1) || null
  const { once } = input.flights
  const idleMinutes = idle ? Number(idle) : null
  const [resources, sessions, worktrees] = await Promise.all([
    readHostResourceMetrics({ platform: input.platform, worktreeVolumePath, once }),
    once(`sessions:${idle}`, () => input.host.sessions(idleMinutes)),
    once('worktrees', () => input.host.liveWorktrees())
  ])
  return {
    ...resources,
    ...(sessions ? { liveSessions: sessions.live, idleSessions: sessions.idle } : {}),
    ...(worktrees === undefined ? {} : { liveWorktrees: worktrees })
  }
}
