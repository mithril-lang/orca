import type { CapacityPolicy } from '../../../../shared/capacity/capacity-policy'
import { readHostResourceMetrics, withTimeout } from './host-capacity-metrics'
import type { CapacityGateHost } from './capacity-gate-contract'
import type { ProbedMetrics } from './host-probe-cache'

/** What a probe depends on; a policy change that alters it invalidates the cached result. */
export function probeKey(policy: CapacityPolicy): string {
  return `${policy.idleSessionMinutes ?? ''}|${policy.worktreeVolumePath ?? ''}`
}

/** Every probe is time-boxed, so a hung mount or scan reads as unknown instead of waiting. */
export async function probeHostMetrics(input: {
  host: CapacityGateHost
  platform: NodeJS.Platform
  key: string
  timeoutMs: number
}): Promise<ProbedMetrics> {
  const separator = input.key.indexOf('|')
  const idle = input.key.slice(0, separator)
  const worktreeVolumePath = input.key.slice(separator + 1) || null
  const { timeoutMs } = input
  const [resources, sessions, worktrees] = await Promise.all([
    readHostResourceMetrics({ platform: input.platform, worktreeVolumePath, timeoutMs }),
    withTimeout(input.host.sessions(idle ? Number(idle) : null), timeoutMs),
    withTimeout(input.host.liveWorktrees(), timeoutMs)
  ])
  return {
    ...resources,
    ...(sessions ? { liveSessions: sessions.live, idleSessions: sessions.idle } : {}),
    ...(worktrees === undefined ? {} : { liveWorktrees: worktrees })
  }
}
