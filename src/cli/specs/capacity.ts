import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CAPACITY_SET_LIMIT_FLAGS = {
  'max-workers': 'maxWorkers',
  'max-bot-turns': 'maxBotTurns',
  'max-sessions': 'maxLiveSessions',
  'max-worktrees': 'maxLiveWorktrees',
  'idle-minutes': 'idleSessionMinutes',
  'min-internal-free-gb': 'minInternalFreeGb',
  'min-worktree-volume-free-pct': 'minWorktreeVolumeFreePct',
  'max-swap-gb': 'maxSwapUsedGb',
  'min-memory-headroom-gb': 'minMemoryHeadroomGb',
  'min-build-test-headroom-gb': 'minBuildTestMemoryHeadroomGb'
} as const

export const CAPACITY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['capacity', 'status'],
    summary: "Show this host's capacity limits, current values and admission queue",
    usage: 'orca capacity status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Read-only. Workers, bot turns, live agent sessions, worktrees, disk watermarks and swap or cgroup memory headroom, each against its limit.',
      'Mode observe (default) records what enforce would queue or refuse without blocking anything; enforce queues or refuses; off skips the checks.',
      'Set ORCA_CAPACITY_ADMISSION=off in the Orca app environment to turn admission off; it wins over the mode setting.'
    ],
    examples: ['orca capacity status', 'orca capacity status --json']
  },
  {
    path: ['capacity', 'set'],
    summary: "Change this host's capacity admission settings",
    usage:
      'orca capacity set [--mode <observe|enforce|off>] [--profile <auto|local-mac|vke|generic>] [--vke-plan <plan>] [--worktree-volume <path>] [--max-workers <n|null>] [--max-normal-workers <n|null>] [--max-build-test-workers <n|null>] [--max-bot-turns <n|null>] [--max-sessions <n|null>] [--max-worktrees <n|null>] [--idle-minutes <n|null>] [--min-internal-free-gb <n|null>] [--min-worktree-volume-free-pct <n|null>] [--max-swap-gb <n|null>] [--min-memory-headroom-gb <n|null>] [--min-build-test-headroom-gb <n|null>] [--reset] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'mode',
      'profile',
      'vke-plan',
      'worktree-volume',
      'max-normal-workers',
      'max-build-test-workers',
      'reset',
      ...Object.keys(CAPACITY_SET_LIMIT_FLAGS)
    ],
    notes: [
      'null turns that one limit off. --reset drops saved capacity settings before applying the other flags.',
      'On a VKE host the normal-worker limit never exceeds the physical ceiling, whatever is set.'
    ],
    examples: [
      'orca capacity set --max-workers 8',
      'orca capacity set --mode enforce',
      'orca capacity set --profile vke --vke-plan vc2-6c-16gb'
    ]
  }
]
