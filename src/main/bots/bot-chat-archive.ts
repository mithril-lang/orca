// Archive a bot's individual chat: stop it and close it without the background hold a bot chat's tab
// close keeps, so it takes no mail (its items' mail lands in Home Chat) until it is restored. History stays.
import { BOT_ARCHIVED_CHATS_MAX, type Bot } from '../../shared/bot-types'
import { bareBotChatId, type BotChatRow } from '../../shared/bots/bot-chat-row'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotChats } from '../runtime/rpc/methods/bots-chats'
import { botOfSession } from './bot-session-tabs'
import { BotChatArchiveRefusal } from './bot-chat-archive-refusal'

type ArchiveRuntime = OrcaRuntimeService

/** The bot `selector` names by id or name (any case); without one, the calling chat's bot. A chat of
 *  another bot is refused, as New Home Chat refuses it: a bot archives and restores only its own chats. */
export function botForChatArchive(
  runtime: Pick<OrcaRuntimeService, 'bots'>,
  selector: string | undefined,
  callerSessionId: string | undefined
): Bot {
  const bots = runtime.bots.list()
  const key = selector?.toLowerCase()
  const bot = selector
    ? (bots.find((entry) => entry.id === selector) ??
      bots.find((entry) => entry.name.toLowerCase() === key))
    : callerSessionId
      ? botOfSession(runtime.bots, callerSessionId)
      : null
  if (!bot) {
    throw new BotChatArchiveRefusal(
      'bot_not_found',
      selector ? `No bot named ${selector}` : 'Name the bot, or run this from the bot’s chat.'
    )
  }
  const callerBot = callerSessionId ? botOfSession(runtime.bots, callerSessionId) : null
  if (callerBot && callerBot.id !== bot.id) {
    throw new BotChatArchiveRefusal(
      'bot_chat_other_bot',
      `${callerBot.name}'s chat cannot archive or restore ${bot.name}'s chats.`
    )
  }
  return bot
}

type ArchiveMarks = Pick<OrcaRuntimeService['bots'], 'list' | 'update'>

function isArchived(bots: ArchiveMarks, bot: Bot, chatId: string): boolean {
  const saved = bots.list().find((entry) => entry.id === bot.id) ?? bot
  return (saved.archivedChats ?? []).includes(chatId)
}

function markArchived(bots: ArchiveMarks, bot: Bot, chatId: string, archived: boolean) {
  return bots.update(bot.id, (saved) => {
    const others = (saved.archivedChats ?? []).filter((id) => id !== chatId)
    if (archived && others.length >= BOT_ARCHIVED_CHATS_MAX) {
      throw new BotChatArchiveRefusal(
        'bot_chat_archive_capacity',
        'Restore an archived chat before archiving another.'
      )
    }
    return { archivedChats: archived ? [...others, chatId] : others }
  })
}

async function botChatRow(
  runtime: ArchiveRuntime,
  bot: Bot,
  chatId: string,
  callerSessionId: string | null
): Promise<BotChatRow> {
  const row = (await readBotChats(runtime, bot, callerSessionId, true)).find(
    (chat) => chat.id === chatId
  )
  if (!row) {
    throw new BotChatArchiveRefusal('bot_chat_not_found', `${bot.name} has no chat ${chatId}`)
  }
  return row
}

/** The session running the chat now: a /clear moves it on from the id the chat is listed by. */
function liveSessionId(chatId: string): string {
  const store = readAgentSessionRecordStore()
  return (store && lineageLiveSession(store, chatId)?.sessionId) ?? chatId
}

function requireHost() {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new BotChatArchiveRefusal('bot_chat_stop_failed', 'The chat host is not running.')
  }
  return host
}

/** Refuses Home Chat, the asking chat, and a chat mid-turn (it is never interrupted). */
export async function archiveBotChat(
  runtime: ArchiveRuntime,
  bot: Bot,
  chatIdText: string,
  callerSessionId: string | null
): Promise<{ ok: true; chatId: string; sessionId: string; closed: true }> {
  const chatId = bareBotChatId(chatIdText)
  const row = await botChatRow(runtime, bot, chatId, callerSessionId)
  if (row.home) {
    throw new BotChatArchiveRefusal('bot_chat_is_home', 'Home Chat cannot be archived.')
  }
  if (row.self) {
    throw new BotChatArchiveRefusal('bot_chat_is_caller', 'A chat cannot archive itself.')
  }
  // A chat already closed (an earlier Home Chat, a chat ended another way) is not archive's to mark.
  if (row.closed) {
    throw new BotChatArchiveRefusal('bot_chat_not_open', 'The chat is already closed.')
  }
  const sessionId = liveSessionId(chatId)
  const host = requireHost()
  // Marked first, so a chat this closes can always be restored; a refusal that leaves it open unmarks it.
  await markArchived(runtime.bots, bot, chatId, true)
  try {
    await closeArchivedChat(runtime, host, bot, chatId, sessionId, callerSessionId)
  } catch (error) {
    // A chat this left closed keeps its mark, so it can still be restored.
    const now = await botChatRow(runtime, bot, chatId, callerSessionId).catch(() => null)
    if (now && !now.closed) {
      await markArchived(runtime.bots, bot, chatId, false).catch(() => {})
    }
    throw error
  }
  return { ok: true, chatId, sessionId, closed: true }
}

async function closeArchivedChat(
  runtime: ArchiveRuntime,
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  bot: Bot,
  chatId: string,
  sessionId: string,
  callerSessionId: string | null
): Promise<void> {
  // Only a chat the host proves idle stops; a turn running or a work state it cannot read is refused.
  const seen: { state?: 'idle' | 'busy' | 'unknown' } = {}
  const stopped = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    admitClose: (work) => {
      seen.state = work.state
      return work.state === 'idle'
    }
  })
  if (seen.state === 'busy') {
    throw new BotChatArchiveRefusal(
      'bot_chat_turn_in_flight',
      'The chat is working on a turn. Archive it once the turn ends.'
    )
  }
  if (seen.state === 'unknown') {
    throw new BotChatArchiveRefusal(
      'bot_chat_state_unknown',
      'Orca cannot tell whether the chat is working. Try again once it settles.'
    )
  }
  if (!stopped.stopped) {
    throw new BotChatArchiveRefusal(
      'bot_chat_stop_failed',
      stopped.reason ?? 'The chat did not stop.'
    )
  }
  // The close retires a tab it captured; a chat held in the background, or one whose tab changed, is
  // closed here, and never held in the background again.
  await host.setSessionTabVisibility(sessionId, false)
  if (!(await botChatRow(runtime, bot, chatId, callerSessionId)).closed) {
    throw new BotChatArchiveRefusal('bot_chat_still_open', 'The chat stopped but still takes mail.')
  }
}

/** Opens a chat archive closed again with no tab, as a bot's background chat is: it takes mail again.
 *  A chat closed another way (an earlier Home Chat, a tab a person closed) is refused. */
export async function restoreBotChat(
  runtime: ArchiveRuntime,
  bot: Bot,
  chatIdText: string
): Promise<{ ok: true; chatId: string; closed: false }> {
  // Restoring opens a bot's chat, which nothing does while bots are off.
  runtime.bots.assertEnabled()
  const chatId = bareBotChatId(chatIdText)
  const row = await botChatRow(runtime, bot, chatId, null)
  const archived = isArchived(runtime.bots, bot, chatId)
  if (row.closed) {
    if (!archived) {
      throw new BotChatArchiveRefusal(
        'bot_chat_not_archived',
        'Only a chat `orca bot chats archive` closed can be restored.'
      )
    }
    await requireHost().setSessionTabVisibility(liveSessionId(chatId), false, undefined, {
      background: true
    })
    const after = await botChatRow(runtime, bot, chatId, null)
    if (after.closed) {
      throw new BotChatArchiveRefusal(
        'bot_chat_still_closed',
        `The chat cannot take mail (${after.reason ?? 'closed'}).`
      )
    }
  }
  if (archived) {
    await markArchived(runtime.bots, bot, chatId, false)
  }
  return { ok: true, chatId, closed: false }
}
