import type {
  CapacityDecision,
  CapacityLimitId,
  CapacityPolicy,
  CapacityReason,
  CapacityRequest,
  HostSnapshot
} from './capacity-policy'

/** Pure: same policy, snapshot and request always give the same decision. */
export function admit(
  policy: CapacityPolicy,
  snapshot: HostSnapshot,
  request: CapacityRequest
): CapacityDecision {
  const warnings: string[] = []
  if (policy.mode === 'off') {
    return { decision: 'admit', warnings }
  }
  const checks = checksFor(policy, snapshot, request)
  for (const check of checks) {
    if (check.max === null) {
      continue
    }
    if (check.current === undefined) {
      if (check.failClosedWhenMissing) {
        return queue(check.limit, null, check.max, check.unit, warnings)
      }
      warnings.push(`${check.limit}: metric unavailable; admitted without this check`)
      continue
    }
    const over = check.floor
      ? check.current < check.max
      : check.above
        ? check.current > check.max
        : check.current >= check.max
    if (over) {
      return queue(check.limit, check.current, check.max, check.unit, warnings)
    }
  }
  return { decision: 'admit', warnings }
}

type Check = {
  limit: CapacityLimitId
  current: number | undefined
  max: number | null
  unit: CapacityReason['unit']
  /** floor: refuse below max (watermarks); above: refuse only past max (swap); else refuse at max. */
  floor?: boolean
  above?: boolean
  failClosedWhenMissing?: boolean
}

function checksFor(
  policy: CapacityPolicy,
  snapshot: HostSnapshot,
  request: CapacityRequest
): Check[] {
  const internalDisk: Check = {
    limit: 'internal_disk',
    current: snapshot.freeDiskGb?.internal,
    max: policy.minInternalFreeGb,
    unit: 'gb',
    floor: true,
    failClosedWhenMissing: true
  }
  // Only a new worktree lands on the worktree volume.
  const worktreeVolume: Check = {
    limit: 'worktree_volume',
    current: snapshot.worktreeVolumeFreePct,
    max: policy.minWorktreeVolumeFreePct,
    unit: 'pct',
    floor: true,
    failClosedWhenMissing: true
  }
  const headroom: Check = {
    limit: 'memory_headroom',
    current: snapshot.memoryHeadroomGb,
    max: policy.minMemoryHeadroomGb,
    unit: 'gb',
    floor: true
  }
  if (request.kind === 'worktree') {
    return [liveWorktrees(policy, snapshot), internalDisk, worktreeVolume]
  }
  if (request.kind === 'bot_turn') {
    return [
      {
        limit: 'bot_turns',
        current: snapshot.activeBotTurns,
        max: policy.maxBotTurns,
        unit: 'count'
      },
      liveSessions(policy, snapshot),
      headroom
    ]
  }
  const active = snapshot.activeWorkers
  const total = active ? active.normal + active.build_test : undefined
  const laneLimit: CapacityLimitId =
    request.lane === 'build_test' ? 'workers_build_test' : 'workers_normal'
  const workspace = request.workspace
  const workspaceMax = workspace?.maxWorkersByLane[request.lane]
  return [
    { limit: 'workers', current: total, max: policy.maxWorkers, unit: 'count' },
    {
      limit: laneLimit,
      current: active?.[request.lane],
      max: policy.maxWorkersByLane[request.lane],
      unit: 'count'
    },
    {
      limit: 'workspace_workers',
      current: workspace?.activeWorkersByLane[request.lane],
      max: workspaceMax ?? null,
      unit: 'count'
    },
    liveSessions(policy, snapshot),
    ...(request.createsWorktree ? [liveWorktrees(policy, snapshot), worktreeVolume] : []),
    internalDisk,
    {
      limit: 'swap',
      current: snapshot.swapUsedGb,
      max: policy.maxSwapUsedGb,
      unit: 'gb',
      above: true
    },
    headroom,
    ...(request.lane === 'build_test'
      ? [
          {
            ...headroom,
            limit: 'build_test_memory_headroom' as const,
            max: policy.minBuildTestMemoryHeadroomGb
          }
        ]
      : [])
  ]
}

function liveSessions(policy: CapacityPolicy, snapshot: HostSnapshot): Check {
  return {
    limit: 'live_sessions',
    current: snapshot.liveSessions,
    max: policy.maxLiveSessions,
    unit: 'count'
  }
}

function liveWorktrees(policy: CapacityPolicy, snapshot: HostSnapshot): Check {
  return {
    limit: 'live_worktrees',
    current: snapshot.liveWorktrees,
    max: policy.maxLiveWorktrees,
    unit: 'count'
  }
}

function queue(
  limit: CapacityLimitId,
  current: number | null,
  max: number,
  unit: CapacityReason['unit'],
  warnings: string[]
): CapacityDecision {
  return { decision: 'queue', reason: describeCapacityReason(limit, current, max, unit), warnings }
}

const LIMIT_LABELS: Record<CapacityLimitId, string> = {
  workers: 'workers',
  workers_normal: 'normal workers',
  workers_build_test: 'build/test workers',
  workspace_workers: 'workspace workers',
  bot_turns: 'bot turns',
  live_sessions: 'live sessions',
  live_worktrees: 'live worktrees',
  internal_disk: 'internal disk free',
  worktree_volume: 'worktree volume free',
  swap: 'swap used',
  memory_headroom: 'memory headroom',
  build_test_memory_headroom: 'build/test memory headroom'
}

export function describeCapacityReason(
  limit: CapacityLimitId,
  current: number | null,
  max: number,
  unit: CapacityReason['unit']
): CapacityReason {
  const suffix = unit === 'gb' ? 'GB' : unit === 'pct' ? '%' : ''
  const value = current === null ? 'unknown' : `${round(current)}${suffix}`
  const label = LIMIT_LABELS[limit]
  const message =
    unit === 'count'
      ? `${label} ${value}/${max}`
      : limit === 'swap'
        ? `${label} ${value} > ${max}${suffix}`
        : `${label} ${value} < ${max}${suffix}`
  return { limit, current, max, unit, message }
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}
