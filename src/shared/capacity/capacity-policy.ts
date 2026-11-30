// One pure admission rule shared by the desktop host and orcad; mirrors 1:1 into an OaC object/action later.

export type CapacityLane = 'normal' | 'build_test'

export const CAPACITY_LANES: readonly CapacityLane[] = ['normal', 'build_test']

export type CapacityHostProfile = 'local-mac' | 'vke' | 'generic'

export const VKE_PLANS = [
  'vc2-4c-8gb',
  'vc2-6c-16gb',
  'vc2-8c-32gb',
  'vc2-16c-64gb',
  'vc2-24c-96gb',
  'vhp-12c-24gb-amd',
  'vhf-8c-32gb'
] as const

export type VkePlan = (typeof VKE_PLANS)[number]

/** Null disables a limit. Every value is per host; there is no fleet-wide aggregate. */
export type CapacityLimits = {
  maxWorkers: number | null
  maxWorkersByLane: Record<CapacityLane, number | null>
  maxBotTurns: number | null
  maxLiveSessions: number | null
  maxLiveWorktrees: number | null
  idleSessionMinutes: number | null
  minInternalFreeGb: number | null
  minWorktreeVolumeFreePct: number | null
  maxSwapUsedGb: number | null
  /** Headroom below which any new lane (worker or bot turn) waits. */
  minMemoryHeadroomGb: number | null
  /** Headroom below which a new build/test worker waits. */
  minBuildTestMemoryHeadroomGb: number | null
}

/** observe: decide and record, never queue or refuse. enforce: queue or refuse. off: skip. */
export type CapacityMode = 'observe' | 'enforce' | 'off'

export const CAPACITY_MODES = ['observe', 'enforce', 'off'] as const

export type CapacityPolicy = CapacityLimits & {
  id: string
  profile: CapacityHostProfile
  mode: CapacityMode
  /** env: ORCA_CAPACITY_ADMISSION=off won; setting: capacityAdmission.mode; default: observe. */
  modeSource: 'env' | 'setting' | 'default'
  /** Physical ceilings an override can never exceed (VKE: hard normal-turn ceiling). */
  ceilings: Partial<Record<CapacityLane, number>>
  /** Where new worktrees land; the worktree-volume watermark is measured here. */
  worktreeVolumePath: string | null
}

export type CapacityLimitOverrides = Partial<
  Omit<CapacityLimits, 'maxWorkersByLane'> & {
    maxWorkersByLane: Partial<Record<CapacityLane, number | null>>
  }
>

export type CapacityAdmissionGlobalSettings = {
  /** Host capacity admission. Absent means this host's defaults in observe mode. */
  capacityAdmission?: CapacityAdmissionSettings
}

export type CapacityAdmissionSettings = {
  /** Default observe. ORCA_CAPACITY_ADMISSION=off is the env kill switch and wins. */
  mode?: CapacityMode
  /** Default 'auto': ORCA_VKE_PLAN selects vke, macOS selects local-mac, else generic. */
  profile?: 'auto' | CapacityHostProfile
  vkePlan?: VkePlan
  worktreeVolumePath?: string
  overrides?: CapacityLimitOverrides
}

/** Missing (undefined) metrics are unknown, not zero. */
export type HostSnapshot = {
  activeWorkers?: Record<CapacityLane, number>
  activeBotTurns?: number
  liveSessions?: number
  idleSessions?: number
  liveWorktrees?: number
  /** Free GB per measured volume, keyed by role. */
  freeDiskGb?: { internal?: number; worktreeVolume?: number }
  worktreeVolumeFreePct?: number
  swapUsedGb?: number
  memoryHeadroomGb?: number
  cpuThrottledPct?: number
}

/** Per-Workspace slots (product plans) arrive later; the rule already honours them. */
export type WorkspaceCapacityOverride = {
  workspaceId: string
  maxWorkersByLane: Partial<Record<CapacityLane, number>>
  activeWorkersByLane: Record<CapacityLane, number>
}

export type CapacityRequest =
  | {
      kind: 'worker'
      lane: CapacityLane
      createsWorktree: boolean
      workspace?: WorkspaceCapacityOverride
    }
  | { kind: 'bot_turn' }
  | { kind: 'worktree' }

export type CapacityLimitId =
  | 'workers'
  | 'workers_normal'
  | 'workers_build_test'
  | 'workspace_workers'
  | 'bot_turns'
  | 'live_sessions'
  | 'live_worktrees'
  | 'internal_disk'
  | 'worktree_volume'
  | 'swap'
  | 'memory_headroom'
  | 'build_test_memory_headroom'

export type CapacityReason = {
  limit: CapacityLimitId
  /** Null when the metric could not be read (disk fails closed). */
  current: number | null
  max: number
  unit: 'count' | 'gb' | 'pct'
  message: string
}

export type CapacityDecision =
  /** `observed` is the reason an enforcing gate would have queued this request. */
  | { decision: 'admit'; warnings: string[]; observed?: CapacityReason }
  | { decision: 'queue'; reason: CapacityReason; warnings: string[] }

const LOCAL_MAC_LIMITS: CapacityLimits = {
  maxWorkers: 6,
  maxWorkersByLane: { normal: null, build_test: null },
  maxBotTurns: 12,
  maxLiveSessions: 18,
  maxLiveWorktrees: 48,
  idleSessionMinutes: 30,
  minInternalFreeGb: 30,
  minWorktreeVolumeFreePct: 10,
  maxSwapUsedGb: 4,
  minMemoryHeadroomGb: null,
  minBuildTestMemoryHeadroomGb: null
}

// orca-0: total 6 = normal 5 + build/test 1; cgroup headroom replaces swap on Linux.
const VKE_LIMITS: CapacityLimits = {
  maxWorkers: 6,
  maxWorkersByLane: { normal: 5, build_test: 1 },
  maxBotTurns: null,
  maxLiveSessions: null,
  maxLiveWorktrees: null,
  idleSessionMinutes: null,
  minInternalFreeGb: null,
  minWorktreeVolumeFreePct: 15,
  maxSwapUsedGb: null,
  minMemoryHeadroomGb: 6,
  minBuildTestMemoryHeadroomGb: 12
}

/** Safe physical normal-turn ceiling on a vc2-6c-16gb class box; overrides clamp here. */
export const VKE_NORMAL_TURN_CEILING = 8

export const VKE_WORKTREE_VOLUME_PATH = '/opt/data'

export function defaultCapacityPolicy(
  profile: CapacityHostProfile,
  vkePlan: VkePlan = 'vc2-6c-16gb'
): CapacityPolicy {
  if (profile === 'vke') {
    const small = vkePlan === 'vc2-4c-8gb'
    return {
      ...VKE_LIMITS,
      ...(small ? { maxWorkers: 5, maxWorkersByLane: { normal: 5, build_test: 0 } } : {}),
      id: `vke:${vkePlan}`,
      profile,
      mode: 'observe',
      modeSource: 'default',
      ceilings: { normal: small ? 5 : VKE_NORMAL_TURN_CEILING, build_test: small ? 0 : 1 },
      worktreeVolumePath: VKE_WORKTREE_VOLUME_PATH
    }
  }
  return {
    ...LOCAL_MAC_LIMITS,
    ...(profile === 'generic' ? { maxSwapUsedGb: null } : {}),
    id: profile,
    profile,
    mode: 'observe',
    modeSource: 'default',
    ceilings: {},
    worktreeVolumePath: null
  }
}

export function isVkePlan(value: unknown): value is VkePlan {
  return VKE_PLANS.some((plan) => plan === value)
}

export function resolveCapacityHostProfile(input: {
  settings?: CapacityAdmissionSettings
  platform: string
  vkePlanEnv?: string
}): { profile: CapacityHostProfile; vkePlan?: VkePlan } {
  const requested = input.settings?.profile ?? 'auto'
  const envPlan = isVkePlan(input.vkePlanEnv) ? input.vkePlanEnv : undefined
  const vkePlan = input.settings?.vkePlan ?? envPlan
  if (requested !== 'auto') {
    return requested === 'vke' ? { profile: 'vke', vkePlan } : { profile: requested }
  }
  if (envPlan) {
    return { profile: 'vke', vkePlan }
  }
  return { profile: input.platform === 'darwin' ? 'local-mac' : 'generic' }
}

export function resolveCapacityPolicy(input: {
  settings?: CapacityAdmissionSettings
  platform: string
  env: { ORCA_CAPACITY_ADMISSION?: string; ORCA_VKE_PLAN?: string }
  defaultWorktreeVolumePath?: string | null
}): CapacityPolicy {
  const { profile, vkePlan } = resolveCapacityHostProfile({
    settings: input.settings,
    platform: input.platform,
    vkePlanEnv: input.env.ORCA_VKE_PLAN
  })
  const base = defaultCapacityPolicy(profile, vkePlan)
  const overrides = input.settings?.overrides ?? {}
  const killed = /^(0|off|false|disabled)$/i.test(input.env.ORCA_CAPACITY_ADMISSION?.trim() ?? '')
  const byLane = { ...base.maxWorkersByLane, ...overrides.maxWorkersByLane }
  for (const lane of CAPACITY_LANES) {
    const ceiling = base.ceilings[lane]
    if (ceiling !== undefined) {
      byLane[lane] = Math.min(byLane[lane] ?? ceiling, ceiling)
    }
  }
  return {
    ...base,
    ...overrides,
    maxWorkersByLane: byLane,
    mode: killed ? 'off' : (input.settings?.mode ?? 'observe'),
    modeSource: killed ? 'env' : input.settings?.mode ? 'setting' : 'default',
    worktreeVolumePath:
      input.settings?.worktreeVolumePath ??
      base.worktreeVolumePath ??
      input.defaultWorktreeVolumePath ??
      null
  }
}
