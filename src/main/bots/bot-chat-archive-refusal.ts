/** Why `bots.chats.archive` or `bots.chats.restore` did nothing; the code is the RPC error code. */
export type BotChatArchiveRefusalCode =
  | 'bot_not_found'
  | 'bot_chat_not_found'
  | 'bot_chat_is_home'
  | 'bot_chat_is_caller'
  | 'bot_chat_turn_in_flight'
  | 'bot_chat_stop_failed'
  | 'bot_chat_still_open'
  | 'bot_chat_still_closed'
  | 'bot_chat_other_bot'
  | 'bot_chat_not_archived'
  | 'bot_chat_not_open'
  | 'bot_chat_state_unknown'
  | 'bot_chat_archive_capacity'

export class BotChatArchiveRefusal extends Error {
  constructor(
    readonly code: BotChatArchiveRefusalCode,
    message: string
  ) {
    super(message)
    this.name = 'BotChatArchiveRefusal'
  }
}
