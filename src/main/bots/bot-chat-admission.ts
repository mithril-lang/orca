// Ontology admission (`mithril-oac`) before a bot's chat takes a turn; a refusal throws.
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import {
  admitBotTurn,
  mithrilOacAdmissionRunner,
  ORCA_ADMISSION_BOT
} from '../orchestration/admission/mithril-oac-admission'

export type BotChatAdmission = {
  /** Runs before any turn is delivered. Throws to refuse it. */
  admitTurn?: (bot: Bot, sessionId: string) => Promise<void>
}

export async function admitBotChatTurn(bot: Bot, sessionId: string): Promise<void> {
  await admitBotTurn(mithrilOacAdmissionRunner, {
    botId: bot.id,
    botName: ORCA_ADMISSION_BOT,
    path: join(homedir(), '.orca', 'bots', bot.folder),
    sessionId
  })
}
