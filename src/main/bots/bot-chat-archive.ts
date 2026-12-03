// Archive a bot's individual chat: stop it and close it without the background hold a bot chat's tab
// close keeps, so it takes no mail (its items' mail lands in Home Chat) until it is restored. History stays.
import type { Bot } from '../../shared/bot-types'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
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

/** The bot `selector` names by id or name (any case); without one, the calling chat's bot. */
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
  return bot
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
  chatId: string,
  callerSessionId: string | null
): Promise<{ ok: true; chatId: string; sessionId: string; closed: true }> {
  const row = await botChatRow(runtime, bot, chatId, callerSessionId)
  if (row.home) {
    throw new BotChatArchiveRefusal('bot_chat_is_home', 'Home Chat cannot be archived.')
  }
  if (row.self) {
    throw new BotChatArchiveRefusal('bot_chat_is_caller', 'A chat cannot archive itself.')
  }
  const sessionId = liveSessionId(chatId)
  const host = requireHost()
  let busy = false
  const stopped = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    admitClose: (work) => {
      busy = work.state === 'busy'
      return !busy
    }
  })
  if (busy) {
    throw new BotChatArchiveRefusal(
      'bot_chat_turn_in_flight',
      'The chat is working on a turn. Archive it once the turn ends.'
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
  runtime
    .getOrchestrationDb()
    .recordBotChatArchive(bot.id, chatId, liveSessionId(chatId))
  return { ok: true, chatId, sessionId, closed: true }
}

/** Opens an archived chat again with no tab, as a bot's background chat is: it takes mail again. */
export async function restoreBotChat(
  runtime: ArchiveRuntime,
  bot: Bot,
  chatId: string
): Promise<{ ok: true; chatId: string; closed: false }> {
  const row = await botChatRow(runtime, bot, chatId, null)
  const rootId = liveSessionId(chatId)
  if (!runtime.getOrchestrationDb().wasBotChatArchived(bot.id, chatId, rootId)) {
    throw new BotChatArchiveRefusal(
      'bot_chat_not_archived',
      'Only a chat archived through Orca can be restored.'
    )
  }
  if (row.closed) {
    await requireHost().setSessionTabVisibility(rootId, false, undefined, {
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
  return { ok: true, chatId, closed: false }
}
