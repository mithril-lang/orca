// `bots.chats.archive` / `bots.chats.restore`: close one of a bot's individual chats so it takes no
// mail (history stays), and open it again.
import { BotChatArchive, BotChatRestore } from '../../../../shared/rpc-contract/bots-params'
import { archiveBotChat, botForChatArchive, restoreBotChat } from '../../../bots/bot-chat-archive'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { InvalidArgumentError } from '../core'
import { defineMethod } from '../core'

/** An agent may archive or restore only its own bot's chats; owner and paired clients keep their existing path. */
function callerForBot(
  runtime: Parameters<typeof botForChatArchive>[0],
  botSelector: string | undefined,
  callerSessionId: string | undefined
) {
  if (!callerSessionId) return { caller: undefined, callingBot: null }
  const callingBot = botOfSession(runtime.bots, callerSessionId)
  if (!callingBot) return { caller: callerSessionId, callingBot: null }
  if (botSelector) {
    const selected = botForChatArchive(runtime, botSelector, undefined)
    if (selected.id !== callingBot.id) {
      throw new InvalidArgumentError('A bot can archive or restore only its own chats.')
    }
  }
  return { caller: callerSessionId, callingBot }
}

export const BOT_CHATS_ARCHIVE_METHODS = [
  defineMethod({
    name: 'bots.chats.archive',
    permission: 'workspace',
    params: BotChatArchive,
    handler: async (params, { runtime, pairedDeviceId }) => {
      if (params.probe) {
        return { ok: true as const, supported: true as const }
      }
      // A session id names a chat only on its own host.
      const caller = pairedDeviceId === undefined ? params.callerSessionId : undefined
      const { callingBot } = callerForBot(runtime, params.bot, caller)
      const bot = callingBot ?? botForChatArchive(runtime, params.bot, caller)
      return archiveBotChat(runtime, bot, params.chatId, caller ?? null)
    }
  }),
  defineMethod({
    name: 'bots.chats.restore',
    permission: 'workspace',
    params: BotChatRestore,
    handler: async (params, { runtime, pairedDeviceId }) => {
      const caller = pairedDeviceId === undefined ? params.callerSessionId : undefined
      const { callingBot } = callerForBot(runtime, params.bot, caller)
      const bot = callingBot ?? botForChatArchive(runtime, params.bot, caller)
      return restoreBotChat(runtime, bot, params.chatId)
    }
  })
]
