import type { Bot } from '../bot-types'

/** Bot fields only the host sets, never a `bots.update` caller. */
export type BotHostOnlyFields = Pick<
  Bot,
  'google' | 'acceptedOffers' | 'handedPairedWorkspaces' | 'itemsSeen' | 'archivedChats'
>
