// `orca bot create`: creates a bot; with --offer it shows the owner a card instead, which creates
// nothing until they press Create bot.
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_TEMPLATES, botTemplate } from '../../shared/bots/bot-templates'
import type { HandedWorkspace } from '../../shared/bots/bot-made-for-workspaces'
import type {
  RuntimeWorktreePsSummary,
  RuntimeWorktreeRecord
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { callBots } from './bot'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'
import { readWorktreePsAcrossServers } from '../workspaces/worktree-ps-fleet'

/** The listed row a selector names, when exactly one does. */
function rowFor(
  rows: RuntimeWorktreePsSummary[],
  selector: string
): RuntimeWorktreePsSummary | undefined {
  const value = selector.replace(/^(id|name):/, '')
  const matches = rows.filter((row) =>
    selector.startsWith('id:')
      ? row.worktreeId === value
      : selector.startsWith('name:')
        ? row.displayName === value
        : row.worktreeId === value || row.displayName === value
  )
  return matches.length === 1 ? matches[0] : undefined
}

async function worktreesOf(client: RuntimeClient, selectors: string[]): Promise<HandedWorkspace[]> {
  if (selectors.length === 0) {
    return []
  }
  // Listed rows cover paired servers too; anything else is resolved here.
  const rows = (await readWorktreePsAcrossServers(client, { limit: WORKTREE_PS_SINCE_READ_LIMIT }))
    .result.worktrees
  const found: HandedWorkspace[] = []
  for (const selector of selectors) {
    const row = rowFor(rows, selector)
    const record = row
      ? { id: row.worktreeId, displayName: row.displayName }
      : (
          await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
            worktree: selector
          })
        ).result.worktree
    if (!found.some((entry) => entry.id === String(record.id))) {
      found.push({ id: String(record.id), name: String(record.displayName || selector) })
    }
  }
  return found
}

/** What `bot create` was told the bot is for, with the template filling what the flags leave out. */
async function proposal({ flags, client }: Parameters<CommandHandler>[0]) {
  const templateId = getOptionalStringFlag(flags, 'template')
  const template = templateId === undefined ? null : botTemplate(templateId)
  if (templateId !== undefined && !template) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--template is one of: ${BOT_TEMPLATES.map((entry) => entry.id).join(', ')}`
    )
  }
  const field = (name: 'purpose' | 'watches' | 'does' | 'reports') =>
    getOptionalStringFlag(flags, name) ?? template?.[name === 'purpose' ? 'line' : name]
  const purpose = field('purpose')
  const watches = field('watches')
  const does = field('does')
  const reports = field('reports')
  return {
    name:
      getOptionalStringFlag(flags, 'name') ??
      template?.name ??
      getRequiredStringFlag(flags, 'name'),
    purpose,
    fields: {
      ...(watches ? { watches } : {}),
      ...(does ? { does } : {}),
      ...(reports ? { reports } : {}),
      ...(template ? { templateId: template.id } : {})
    },
    worktrees: await worktreesOf(client, getRepeatedStringFlag(flags, 'worktree'))
  }
}

async function offer(context: Parameters<CommandHandler>[0]): Promise<void> {
  const callerSessionId = readInjectedAgentSessionId()
  if (!callerSessionId) {
    throw new RuntimeClientError('invalid_argument', "Run this from a bot's chat.")
  }
  const { name, purpose, fields, worktrees } = await proposal(context)
  if (!purpose) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--offer needs --purpose: what the bot is for, in one sentence.'
    )
  }
  const result = await callBots<{ offered: boolean; message: string }>(
    context.client,
    'bots.createOffer',
    {
      callerSessionId,
      name,
      purpose,
      ...fields,
      ...(worktrees.length ? { worktrees } : {})
    }
  )
  printResult(result, context.json, (value) => value.message)
}

async function create(context: Parameters<CommandHandler>[0]): Promise<void> {
  const { name, purpose, fields, worktrees } = await proposal(context)
  const agent = getOptionalStringFlag(context.flags, 'agent')
  const result = await callBots<{ bot: { id: string; name: string } }>(
    context.client,
    'bots.create',
    {
      name,
      ...(agent ? { agent } : {}),
      ...(purpose ? { seed: { purpose, ...fields } } : {}),
      ...(worktrees.length ? { handOff: worktrees } : {})
    }
  )
  printResult(result, context.json, (value) => `Created ${value.bot.name} (${value.bot.id}).`)
}

export const BOT_CREATE_HANDLERS: Record<string, CommandHandler> = {
  'bot create': (context) => (context.flags.has('offer') ? offer(context) : create(context))
}
