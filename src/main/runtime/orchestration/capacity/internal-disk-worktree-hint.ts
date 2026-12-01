import { readdir, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import type { CapacityReason } from '../../../../shared/capacity/capacity-policy'
import { internalVolumeRoot, withTimeout } from './host-capacity-metrics'

const HINT_TIMEOUT_MS = 2_000

/**
 * When a disk floor refused a new worktree and the worktree base sits on the internal disk, names
 * an external volume to move it to. Read only on the refusal path; a hung mount gives no hint.
 */
export async function internalDiskWorktreeHint(input: {
  reason: CapacityReason
  worktreeBasePath: string | null
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  volumesRoot?: string
}): Promise<string | null> {
  const { reason, worktreeBasePath } = input
  const platform = input.platform ?? process.platform
  if (
    (reason.limit !== 'internal_disk' && reason.limit !== 'worktree_volume') ||
    !worktreeBasePath ||
    platform === 'win32'
  ) {
    return null
  }
  const hint = withTimeout(
    suggest(worktreeBasePath, platform, input.env ?? process.env, input.volumesRoot ?? '/Volumes'),
    HINT_TIMEOUT_MS
  )
  return (await hint) ?? null
}

async function suggest(
  base: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  volumesRoot: string
): Promise<string | null> {
  const internal = await deviceOf(internalVolumeRoot(platform))
  if (internal === null || (await nearestDeviceOf(base)) !== internal) {
    return null
  }
  const target =
    env.ORCA_SSD_WORKTREE_BASE?.trim() ||
    (platform === 'darwin' ? await largestExternalVolume(volumesRoot, internal) : null)
  return target
    ? `The worktree base ${base} is on the internal disk; set the workspace directory to ${target} (external volume) and retry.`
    : `The worktree base ${base} is on the internal disk; move the workspace directory to an external volume and retry.`
}

async function largestExternalVolume(
  volumesRoot: string,
  internal: number
): Promise<string | null> {
  const system = await deviceOf('/')
  let best: { path: string; free: number } | null = null
  for (const name of await readdir(volumesRoot).catch(() => [])) {
    const volume = path.join(volumesRoot, name)
    const device = await deviceOf(volume)
    if (device === null || device === internal || device === system) {
      continue
    }
    const stats = await statfs(volume).catch(() => null)
    const free = stats ? Number(stats.bsize) * Number(stats.bavail) : 0
    if (!best || free > best.free) {
      best = { path: volume, free }
    }
  }
  return best ? path.join(best.path, 'worktrees') : null
}

async function deviceOf(target: string): Promise<number | null> {
  try {
    return (await stat(target)).dev
  } catch {
    return null
  }
}

/** A base that does not exist yet lands on its nearest existing ancestor's volume. */
async function nearestDeviceOf(target: string): Promise<number | null> {
  for (let current = path.resolve(target); ; current = path.dirname(current)) {
    const device = await deviceOf(current)
    if (device !== null || path.dirname(current) === current) {
      return device
    }
  }
}
