// A chat may be restored only after `bots.chats.archive` closed it. The row is the archive's provenance:
// Home Chats and chats closed by a tab, delivery failure or an older host never enter this table.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_CHAT_ARCHIVE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_chat_archives (
  bot_id     TEXT NOT NULL,
  chat_id    TEXT NOT NULL,
  root_id    TEXT NOT NULL,
  archived_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (bot_id, chat_id)
);
`

/** Record a successful archive. Re-archiving the same chat refreshes its timestamp. */
export function recordBotChatArchive(
  this: OrchestrationDb,
  botId: string,
  chatId: string,
  rootId: string
): void {
  this.db
    .prepare(
      `INSERT INTO bot_chat_archives (bot_id, chat_id, root_id)
       VALUES (?, ?, ?)
       ON CONFLICT(bot_id, chat_id) DO UPDATE SET root_id = excluded.root_id, archived_at = datetime('now')`
    )
    .run(botId, chatId, rootId)
}

/** Whether this bot's chat was archived through the archive operation. */
export function wasBotChatArchived(
  this: OrchestrationDb,
  botId: string,
  chatId: string,
  rootId: string
): boolean {
  return (
    this.db
      .prepare(
        'SELECT 1 FROM bot_chat_archives WHERE bot_id = ? AND chat_id = ? AND root_id = ?'
      )
      .get(botId, chatId, rootId) !== undefined
  )
}

export type BotChatArchiveMethods = {
  recordBotChatArchive: typeof recordBotChatArchive
  wasBotChatArchived: typeof wasBotChatArchived
}

export function attachBotChatArchiveStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { recordBotChatArchive, wasBotChatArchived })
}
