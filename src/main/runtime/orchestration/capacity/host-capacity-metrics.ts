import { readFile, statfs } from 'node:fs/promises'
import path from 'node:path'
import type { HostSnapshot } from '../../../../shared/capacity/capacity-policy'

const GB = 1024 ** 3
const SWAP_UNIT_GB: Record<string, number> = { K: 1024 ** -2, M: 1024 ** -1, G: 1, T: 1024 }

export type HostResourceMetrics = Pick<
  HostSnapshot,
  'freeDiskGb' | 'worktreeVolumeFreePct' | 'swapUsedGb' | 'memoryHeadroomGb' | 'cpuThrottledPct'
>

/** Runs `start` unless a call under `name` is still in flight, which it reuses; time-boxed. */
export type ProbeOnce = <T>(name: string, start: () => Promise<T>) => Promise<T | undefined>

/** Every reader is best effort: an unreadable or hung metric stays undefined. */
export async function readHostResourceMetrics(input: {
  platform: NodeJS.Platform
  worktreeVolumePath: string | null
  once: ProbeOnce
}): Promise<HostResourceMetrics> {
  const { once, worktreeVolumePath } = input
  const [internal, worktreeVolume, memory] = await Promise.all([
    once('internal-disk', () => readNearestVolume(internalVolumeRoot(input.platform))),
    worktreeVolumePath
      ? once(`worktree-volume:${worktreeVolumePath}`, () => readNearestVolume(worktreeVolumePath))
      : undefined,
    once('memory', () => readMemoryPressure(input.platform))
  ])
  return {
    freeDiskGb: {
      ...(internal ? { internal: internal.freeGb } : {}),
      ...(worktreeVolume ? { worktreeVolume: worktreeVolume.freeGb } : {})
    },
    ...(worktreeVolume ? { worktreeVolumeFreePct: worktreeVolume.freePct } : {}),
    ...memory
  }
}

/** Resolves undefined once `ms` passes; the late result, or failure, is dropped. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    timer.unref?.()
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      }
    )
  })
}

/** macOS: the Data volume holds home and every writable file; older releases fall back to `/`. */
export function internalVolumeRoot(platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    return '/System/Volumes/Data'
  }
  if (platform === 'win32') {
    const anchor = process.env.SystemDrive || process.env.SystemRoot || 'C:'
    return path.win32.parse(anchor).root || `${anchor}\\`
  }
  return '/'
}

/** A worktree root that does not exist yet lives on its nearest existing ancestor's volume. */
export async function readNearestVolume(
  target: string
): Promise<{ freeGb: number; freePct: number } | null> {
  for (let current = path.resolve(target); ; current = path.dirname(current)) {
    const volume = await readVolume(current)
    if (volume || path.dirname(current) === current) {
      return volume
    }
  }
}

async function readVolume(target: string): Promise<{ freeGb: number; freePct: number } | null> {
  try {
    const stats = await statfs(target)
    const free = Number(stats.bsize) * Number(stats.bavail)
    const total = Number(stats.bsize) * Number(stats.blocks)
    if (!Number.isFinite(free) || !Number.isFinite(total) || total <= 0) {
      return null
    }
    return { freeGb: free / GB, freePct: (free / total) * 100 }
  } catch {
    return null
  }
}

async function readMemoryPressure(
  platform: NodeJS.Platform
): Promise<Pick<HostSnapshot, 'swapUsedGb' | 'memoryHeadroomGb' | 'cpuThrottledPct'>> {
  if (platform === 'darwin') {
    return readMacSwap()
  }
  if (platform === 'linux') {
    return readCgroupV2('/sys/fs/cgroup')
  }
  return {}
}

async function readMacSwap(): Promise<Pick<HostSnapshot, 'swapUsedGb'>> {
  try {
    const { runProcess } = await import('@orca/process-host')
    const result = await runProcess({
      program: '/usr/sbin/sysctl',
      args: ['vm.swapusage'],
      timeoutMs: 2_000,
      maxOutputBytes: 4 * 1024
    })
    // `vm.swapusage: total = 8192.00M  used = 7065.25M  free = ...`
    const match = /\bused = ([\d.]+)([KMGT])\b/.exec(result.stdout)
    const perGb = match ? SWAP_UNIT_GB[match[2]!] : undefined
    return match && perGb !== undefined ? { swapUsedGb: Number(match[1]) * perGb } : {}
  } catch {
    return {}
  }
}

/** Headroom = memory.max − anon: file cache is reclaimable, so it does not count as used. */
export async function readCgroupV2(
  root: string
): Promise<Pick<HostSnapshot, 'memoryHeadroomGb' | 'cpuThrottledPct'>> {
  const [max, stat, cpu, meminfo] = await Promise.all([
    readText(path.posix.join(root, 'memory.max')),
    readText(path.posix.join(root, 'memory.stat')),
    readText(path.posix.join(root, 'cpu.stat')),
    readText('/proc/meminfo')
  ])
  const anon = stat ? statValue(stat, 'anon') : null
  const limit =
    max && max.trim() !== 'max'
      ? Number(max.trim())
      : meminfo
        ? (statValue(meminfo.replace(/:/g, ''), 'MemTotal') ?? Number.NaN) * 1024
        : Number.NaN
  const out: Pick<HostSnapshot, 'memoryHeadroomGb' | 'cpuThrottledPct'> = {}
  if (anon !== null && Number.isFinite(limit) && limit > 0) {
    out.memoryHeadroomGb = Math.max(0, limit - anon) / GB
  }
  const periods = cpu ? statValue(cpu, 'nr_periods') : null
  const throttled = cpu ? statValue(cpu, 'nr_throttled') : null
  if (periods && throttled !== null) {
    out.cpuThrottledPct = (throttled / periods) * 100
  }
  return out
}

function statValue(text: string, key: string): number | null {
  const match = new RegExp(`^${key}\\s+(\\d+)`, 'm').exec(text)
  return match ? Number(match[1]) : null
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}
