// `bots.chats.archive` / `bots.chats.restore`: close one of a bot's individual chats so it takes no
// mail (history stays), and open it again.
import { BotChatArchive, BotChatRestore } from '../../../../shared/rpc-contract/bots-params'
import { archiveBotChat, botForChatArchive, restoreBotChat } from '../../../bots/bot-chat-archive'
import { defineMethod } from '../core'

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
      const bot = botForChatArchive(runtime, params.bot, caller)
      return archiveBotChat(runtime, bot, params.chatId, caller ?? null)
    }
  }),
  defineMethod({
    name: 'bots.chats.restore',
    permission: 'workspace',
    params: BotChatRestore,
    handler: async (params, { runtime, pairedDeviceId }) => {
      const caller = pairedDeviceId === undefined ? params.callerSessionId : undefined
      return restoreBotChat(runtime, botForChatArchive(runtime, params.bot, caller), params.chatId)
    }
  })
]
