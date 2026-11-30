import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getOptionalNullableNumberFlag, getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { CAPACITY_SET_LIMIT_FLAGS } from '../specs/capacity'

type CapacityStatus = {
  policy: {
    id: string
    enabled: boolean
    maxWorkers: number | null
    maxWorkersByLane: Record<string, number | null>
    maxBotTurns: number | null
    maxLiveSessions: number | null
    maxLiveWorktrees: number | null
    idleSessionMinutes: number | null
    minInternalFreeGb: number | null
    minWorktreeVolumeFreePct: number | null
    maxSwapUsedGb: number | null
    minMemoryHeadroomGb: number | null
    minBuildTestMemoryHeadroomGb: number | null
    worktreeVolumePath: string | null
  }
  snapshot: {
    activeWorkers?: { normal: number; build_test: number }
    activeBotTurns?: number
    liveSessions?: number
    idleSessions?: number
    liveWorktrees?: number
    freeDiskGb?: { internal?: number; worktreeVolume?: number }
    worktreeVolumeFreePct?: number
    swapUsedGb?: number
    memoryHeadroomGb?: number
    cpuThrottledPct?: number
  }
  decisions: Record<string, string>
  queue: {
    id: string
    kind: string
    label: string
    position: number
    reason: { message: string }
  }[]
  killSwitch: { env: string; active: boolean }
}

export const CAPACITY_HANDLERS: Record<string, CommandHandler> = {
  'capacity status': async ({ client, json }) => {
    printResult(await client.call<CapacityStatus>('capacity.status'), json, formatCapacityStatus)
  },
  'capacity set': async ({ client, flags, json }) => {
    const overrides: Record<string, unknown> = {}
    for (const [flag, key] of Object.entries(CAPACITY_SET_LIMIT_FLAGS)) {
      const value = getOptionalNullableNumberFlag(flags, flag)
      if (value !== undefined) {
        overrides[key] = value
      }
    }
    const normal = getOptionalNullableNumberFlag(flags, 'max-normal-workers')
    const buildTest = getOptionalNullableNumberFlag(flags, 'max-build-test-workers')
    if (normal !== undefined || buildTest !== undefined) {
      overrides.maxWorkersByLane = {
        ...(normal !== undefined ? { normal } : {}),
        ...(buildTest !== undefined ? { build_test: buildTest } : {})
      }
    }
    const enabled = getOptionalStringFlag(flags, 'enabled')
    if (enabled !== undefined && enabled !== 'true' && enabled !== 'false') {
      throw new RuntimeClientError('invalid_argument', '--enabled must be true or false')
    }
    const profile = getOptionalStringFlag(flags, 'profile')
    const vkePlan = getOptionalStringFlag(flags, 'vke-plan')
    const worktreeVolumePath = getOptionalStringFlag(flags, 'worktree-volume')
    const result = await client.call<CapacityStatus>('capacity.update', {
      ...(flags.get('reset') === true ? { reset: true } : {}),
      ...(enabled !== undefined ? { enabled: enabled === 'true' } : {}),
      ...(profile ? { profile } : {}),
      ...(vkePlan ? { vkePlan } : {}),
      ...(worktreeVolumePath ? { worktreeVolumePath } : {}),
      ...(Object.keys(overrides).length > 0 ? { overrides } : {})
    })
    printResult(result, json, formatCapacityStatus)
  }
}

export function formatCapacityStatus(status: CapacityStatus): string {
  const { policy: p, snapshot: s } = status
  const n = (value: number | undefined, digits = 0): string =>
    value === undefined ? 'unknown' : value.toFixed(digits)
  const limit = (value: number | null, suffix = ''): string =>
    value === null ? 'off' : `${value}${suffix}`
  const workers = s.activeWorkers
  const lines = [
    `Capacity admission: ${p.enabled ? 'on' : `OFF${status.killSwitch.active ? ` (setting or ${status.killSwitch.env})` : ''}`} — policy ${p.id}`,
    `  workers          ${workers ? workers.normal + workers.build_test : 'unknown'} / ${limit(p.maxWorkers)}  (normal ${n(workers?.normal)} / ${limit(p.maxWorkersByLane.normal ?? null)}, build/test ${n(workers?.build_test)} / ${limit(p.maxWorkersByLane.build_test ?? null)})`,
    `  bot turns        ${n(s.activeBotTurns)} / ${limit(p.maxBotTurns)}`,
    `  live sessions    ${n(s.liveSessions)} / ${limit(p.maxLiveSessions)}  (idle > ${limit(p.idleSessionMinutes, 'm')}: ${n(s.idleSessions)})`,
    `  live worktrees   ${n(s.liveWorktrees)} / ${limit(p.maxLiveWorktrees)}`,
    `  internal free    ${n(s.freeDiskGb?.internal, 1)}GB (min ${limit(p.minInternalFreeGb, 'GB')})`,
    `  worktree volume  ${n(s.worktreeVolumeFreePct, 1)}% free at ${p.worktreeVolumePath ?? 'unknown'} (min ${limit(p.minWorktreeVolumeFreePct, '%')})`,
    `  swap used        ${n(s.swapUsedGb, 1)}GB (max ${limit(p.maxSwapUsedGb, 'GB')})`,
    `  memory headroom  ${n(s.memoryHeadroomGb, 1)}GB (min ${limit(p.minMemoryHeadroomGb, 'GB')}, build/test ${limit(p.minBuildTestMemoryHeadroomGb, 'GB')})`,
    'Next request would be:',
    ...Object.entries(status.decisions).map(
      ([name, decision]) => `  ${name.padEnd(20)} ${decision}`
    )
  ]
  if (status.queue.length > 0) {
    lines.push(
      'Queued:',
      ...status.queue.map(
        (entry) =>
          `  ${entry.position}. ${entry.kind} ${entry.label} (${entry.id}) — ${entry.reason.message}`
      )
    )
  }
  return lines.join('\n')
}
