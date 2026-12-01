import type { Bot } from '../../shared/bot-types'
import type { BotGitHubShellToken } from '../../shared/rpc-contract/bots-connector-setup-params'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_TOKEN_ENDED, botOfToken } from './bot-of-caller'
import { withBotsCloudClient } from '../connector-cloud/bots-cloud-client'
import { CONNECTOR_PATHS } from '../../shared/connectors/connector-cloud-contract'
import { ConnectorGitHubShellToken } from '../../shared/connector-bot-github-contract'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { botOfSession } from './bot-session-tabs'

export type BotGitHubShellTokenResult = {
  token: string
  expiresAt: string
  repository: string
}

/** The bot a shell token belongs to, identified by the capability Orca injected into its run. */
export function githubShellBot(params: BotGitHubShellToken, context: RpcContext): Bot {
  if (context.pairedDeviceId !== undefined) {
    throw new InvalidArgumentError('GitHub shell tokens are available only on the bot’s own host.')
  }
  if (!context.runtime.bots.enabled()) {
    throw new InvalidArgumentError('Bots are off on this Orca host.')
  }
  const caller = botOfToken(context.runtime, params.botToken, context.pairedDeviceId)
  if (caller.kind === 'ended') {
    throw new InvalidArgumentError(BOT_TOKEN_ENDED)
  }
  if (caller.kind !== 'bot') {
    throw new InvalidArgumentError('This command must run in a bot chat.')
  }
  const bot = params.callerSessionId
    ? botOfSession(context.runtime.bots, params.callerSessionId)
    : caller.bot
  if (!bot || bot.id !== caller.bot.id) {
    throw new InvalidArgumentError('This bot run does not identify an active bot chat.')
  }
  if (!bot.github) {
    throw new InvalidArgumentError(`GitHub is off for ${bot.name}.`)
  }
  return bot
}

/** Whether the cloud reports this bot enabled on GitHub and scoped to the requested repository. */
export function repositoryForBot(
  bot: Pick<Bot, 'github' | 'name'>,
  state: {
    installations: readonly {
      installationId: string
      repositories: readonly { fullName: string }[] | null
    }[]
  },
  repository: string
): string {
  if (!bot.github) {
    throw new InvalidArgumentError(`GitHub is off for ${bot.name}.`)
  }
  const removed = new Set(bot.github.removedInstallationIds ?? [])
  const wanted = repository.toLowerCase()
  const installation = state.installations.find(
    (entry) =>
      !removed.has(entry.installationId) &&
      (entry.repositories === null ||
        entry.repositories.some((repo) => repo.fullName.toLowerCase() === wanted))
  )
  if (!installation) {
    throw new InvalidArgumentError(
      'This bot’s GitHub installation does not include that repository.'
    )
  }
  return installation.installationId
}

/** Exchanges an authenticated bot run for one repository-scoped, short-lived installation token. */
export async function mintBotGitHubShellToken(
  params: BotGitHubShellToken,
  context: RpcContext
): Promise<BotGitHubShellTokenResult> {
  const bot = githubShellBot(params, context)
  const client = context.runtime.getConnectorCloud()
  if (!client) {
    throw new InvalidArgumentError('Orca Cloud is not signed in on this host.')
  }
  const state = await withBotsCloudClient(client, (cloud) => cloud.githubState())
  if (!state.ok) {
    throw new InvalidArgumentError('GitHub is not available for this Orca account.')
  }
  repositoryForBot(bot, state.value, params.repository)
  const answer = await client.call(
    `${CONNECTOR_PATHS.github}/shell-tokens`,
    { v: 1, repository: params.repository },
    ConnectorGitHubShellToken
  )
  if (!answer.ok) {
    throw new InvalidArgumentError('GitHub could not issue a shell token for that repository.')
  }
  if (answer.value.repository.toLowerCase() !== params.repository.toLowerCase()) {
    throw new InvalidArgumentError('GitHub issued a token for another repository.')
  }
  return {
    token: answer.value.token,
    expiresAt: answer.value.expiresAt,
    repository: params.repository
  }
}
