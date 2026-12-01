import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_GITHUB_SHELL_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'github', 'shell-run'],
  summary: 'Run one command with an Orca-issued, repository-scoped GitHub App token',
  usage: 'orca bot github shell-run --repository <owner/repo> --command <command> [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'repository', 'command'],
  examples: [
    'orca bot github shell-run --repository mithril-lang/mithril-fund --command "gh pr view 3946 -R mithril-lang/mithril-fund"'
  ],
  notes: [
    'Uses the calling bot’s host-injected capability and never accepts a bot id or installation token.',
    'The host refuses repositories outside the bot’s enabled GitHub installations. The token is passed only in the child environment; it is not placed on argv, persisted, or printed.',
    'Run from the bot’s own Orca chat on the host. Paired devices and owner terminals are refused.'
  ]
}
