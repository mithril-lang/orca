import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  scaleDirectory,
  scaleRecord
} from '../runtime/agent-session/records/agent-session-scale.test-fixture'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotChats } from '../runtime/rpc/methods/bots-chats'
import { sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import type { BotItemMail } from './bot-items-schema'
import { BOT_CHATS_ARCHIVE_METHODS } from '../runtime/rpc/methods/bots-chats-archive'
import { BOT_ARCHIVED_CHATS_MAX, type Bot } from '../../shared/bot-types'
import { archiveBotChat, botForChatArchive, restoreBotChat } from './bot-chat-archive'
import { makeTestBot } from './bot.test-fixture'

const HOME = '11111111-1111-4111-8111-111111111111'
const CHAT = '22222222-2222-4222-8222-222222222222'
const OTHER_BOT_CHAT = '33333333-3333-4333-8333-333333333333'
const OLD_HOME = '44444444-4444-4444-8444-444444444444'

const host = vi.hoisted(() => {
  const state: { current: unknown; work: 'idle' | 'busy' | 'unknown' } = {
    current: null,
    work: 'idle'
  }
  return state
})
vi.mock(
  '../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStructuredAgentSessionHost: () => host.current
  })
)
// Stopping the provider is the host's; this exercises what archive asks of it and what it leaves.
const close = vi.hoisted(() =>
  vi.fn(
    async (
      sessionId: string,
      options: { admitClose?: (work: { sessionId: string; state: string }) => boolean }
    ) =>
      options.admitClose?.({ sessionId, state: host.work }) === false
        ? { stopped: false, closeAttempted: true }
        : { stopped: true, closeAttempted: true }
  )
)
vi.mock(
  '../runtime/agent-session/lifecycle/structured-agent-session-close',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    closeStructuredAgentSessionChild: close
  })
)
vi.mock('./bot-chat-session', () => ({
  runtimeBotChats: () => ({ ensure: async () => HOME })
}))
vi.mock('./bot-item-chat-notes', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  appendBotItemNote: () => {}
}))

const bot = makeTestBot({
  id: 'ranger',
  name: 'Ranger',
  folderWorkspaceId: 'home-ranger',
  chatSessionId: HOME
})
const other = makeTestBot({ id: 'scout', name: 'Scout', folderWorkspaceId: 'home-scout' })

const dbs: OrchestrationDb[] = []
afterEach(() => {
  dbs.splice(0).forEach((db) => db.close())
  host.current = null
  host.work = 'idle'
  close.mockClear()
})

let saved: Bot = bot
let saveFails = false

async function rig() {
  saved = bot
  saveFails = false
  const chat = (sessionId: string, home: string, name: string) => ({
    ...scaleRecord(sessionId, folderWorkspaceKey(home)),
    conversationName: name,
    lastTurn: { state: 'settled' as const, at: 1, reply: 'Done.' }
  })
  const root = await scaleDirectory()
  await seedTestAgentSessionRecordStore(root, {
    records: [
      chat(HOME, 'home-ranger', 'Home'),
      chat(CHAT, 'home-ranger', 'Release notes'),
      chat(OTHER_BOT_CHAT, 'home-scout', 'Elsewhere'),
      chat(OLD_HOME, 'home-ranger', 'Last week')
    ]
  })
  const store: AgentSessionRecordStore = await openTestAgentSessionRecordStore(root)
  // A bot's chats run in the background; this one has a tab too.
  await store.setSessionTabVisibility(HOME, false, undefined, { background: true })
  await store.setSessionTabVisibility(CHAT, true)
  await store.setSessionTabVisibility(OTHER_BOT_CHAT, false, undefined, { background: true })
  // An earlier Home Chat: New Home Chat closed it without archiving it.
  await store.setSessionTabVisibility(OLD_HOME, false)
  host.current = {
    deps: { store },
    setSessionTabVisibility: (
      ...args: Parameters<AgentSessionRecordStore['setSessionTabVisibility']>
    ) => store.setSessionTabVisibility(...args)
  }
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: archive, the chat list and item mail read only these.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => undefined,
    getOrchestrationDb: () => db,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    bots: {
      list: () => [saved, other],
      assertEnabled: () => {},
      update: async (_id: string, edit: (bot: Bot) => Partial<Bot>) => {
        if (saveFails) {
          throw new Error('disk full')
        }
        saved = { ...saved, ...edit(saved) }
        return saved
      }
    },
    notifyMessageArrived: () => {}
  } as unknown as OrcaRuntimeService
  return { store, db, runtime }
}

const openIds = async (runtime: OrcaRuntimeService) =>
  (await readBotChats(runtime, bot, null)).map((row) => row.id).sort()

describe("archiving a bot's chat", () => {
  it('keeps the oldest chat restorable when the archive is full', async () => {
    const { runtime } = await rig()
    const archivedChats = [
      OLD_HOME,
      ...Array.from({ length: BOT_ARCHIVED_CHATS_MAX - 1 }, (_, index) => `archived-${index}`)
    ]
    saved = { ...saved, archivedChats }

    await expect(archiveBotChat(runtime, bot, CHAT, null)).rejects.toMatchObject({
      code: 'bot_chat_archive_capacity'
    })
    expect(close).not.toHaveBeenCalled()
    expect(saved.archivedChats).toEqual(archivedChats)
    await expect(restoreBotChat(runtime, bot, OLD_HOME)).resolves.toMatchObject({
      chatId: OLD_HOME,
      closed: false
    })
    await expect(archiveBotChat(runtime, bot, CHAT, null)).resolves.toMatchObject({
      chatId: CHAT,
      closed: true
    })
  })

  it('stops it and closes it for good: listed closed only under --all, history kept', async () => {
    const { store, runtime } = await rig()

    expect(await archiveBotChat(runtime, bot, CHAT, null)).toEqual({
      ok: true,
      chatId: CHAT,
      sessionId: CHAT,
      closed: true
    })

    expect(close).toHaveBeenCalledWith(CHAT, expect.anything())
    expect(await openIds(runtime)).toEqual([HOME])
    expect(
      (await readBotChats(runtime, bot, null, true)).find((row) => row.id === CHAT)
    ).toMatchObject({
      closed: true,
      reason: 'ended'
    })
    expect(store.isSessionInBackground(CHAT)).toBe(false)
    expect(store.getConversation(CHAT)?.conversationName).toBe('Release notes')
  })

  it("sends its items' mail to the Home Chat, and to the chat again once restored", async () => {
    const { db, runtime } = await rig()
    const owed = (id: number): BotItemMail => ({
      id,
      ownerBotId: 'ranger',
      chatId: CHAT,
      changes: [
        {
          event: {
            id,
            itemUid: 'item',
            kind: 'commented',
            actor: { kind: 'owner' },
            data: { text: 'Ship it' },
            createdAt: 1
          },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: item mail reads only the uid, number and title of an owner's comment.
          item: { uid: 'item', number: 1, title: 'Release', chatId: CHAT } as never
        }
      ]
    })

    await archiveBotChat(runtime, bot, CHAT, null)
    await sendBotItemMail(runtime, owed(1))
    expect(db.getMessageById('msg_item_e1')?.to_handle).toBe(`orca_session_id:${HOME}`)

    expect(await restoreBotChat(runtime, bot, CHAT)).toEqual({
      ok: true,
      chatId: CHAT,
      closed: false
    })
    expect(await openIds(runtime)).toEqual([HOME, CHAT].sort())
    await sendBotItemMail(runtime, owed(2))
    expect(db.getMessageById('msg_item_e2')?.to_handle).toBe(`orca_session_id:${CHAT}`)
  })

  it('refuses Home Chat, the asking chat, another bot’s chat and a chat mid-turn, changing nothing', async () => {
    const { runtime } = await rig()
    const refusal = (chatId: string, caller: string | null = null) =>
      archiveBotChat(runtime, bot, chatId, caller).catch((error: { code: string }) => error.code)

    expect(await refusal(HOME)).toBe('bot_chat_is_home')
    expect(await refusal(CHAT, CHAT)).toBe('bot_chat_is_caller')
    expect(await refusal(OTHER_BOT_CHAT)).toBe('bot_chat_not_found')
    host.work = 'busy'
    expect(await refusal(CHAT)).toBe('bot_chat_turn_in_flight')

    expect(await openIds(runtime)).toEqual([HOME, CHAT].sort())
    expect(() => botForChatArchive(runtime, 'nobody', undefined)).toThrow(
      expect.objectContaining({ code: 'bot_not_found' })
    )
    expect(botForChatArchive(runtime, 'ranger', undefined).id).toBe('ranger')
    expect(botForChatArchive(runtime, 'SCOUT', undefined)).toBe(other)
  })

  it('restores only its own chats', async () => {
    const { runtime } = await rig()
    await expect(restoreBotChat(runtime, bot, OTHER_BOT_CHAT)).rejects.toMatchObject({
      code: 'bot_chat_not_found'
    })
  })
  it('restores only a chat archive closed, not an earlier Home Chat', async () => {
    const { runtime } = await rig()
    await expect(restoreBotChat(runtime, bot, OLD_HOME)).rejects.toMatchObject({
      code: 'bot_chat_not_archived'
    })
    await expect(archiveBotChat(runtime, bot, OLD_HOME, null)).rejects.toMatchObject({
      code: 'bot_chat_not_open'
    })
    await expect(restoreBotChat(runtime, bot, OLD_HOME)).rejects.toMatchObject({
      code: 'bot_chat_not_archived'
    })
    expect(await openIds(runtime)).toEqual([HOME, CHAT].sort())

    await archiveBotChat(runtime, bot, CHAT, null)
    await restoreBotChat(runtime, bot, CHAT)
    await archiveBotChat(runtime, bot, CHAT, null)
    expect(await restoreBotChat(runtime, bot, CHAT)).toMatchObject({ closed: false })
  })

  it("refuses another bot's chat as the caller, through the RPC handlers", async () => {
    const { runtime } = await rig()
    const call = (name: string, params: Record<string, unknown>) =>
      BOT_CHATS_ARCHIVE_METHODS.find((method) => method.name === name)!
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both handlers read only these params and the runtime.
        .handler(params as never, { runtime, pairedDeviceId: undefined } as never)
        .catch((error: { code: string }) => error.code)

    expect(
      await call('bots.chats.archive', {
        bot: 'Ranger',
        chatId: CHAT,
        callerSessionId: OTHER_BOT_CHAT
      })
    ).toBe('bot_chat_other_bot')
    expect(await openIds(runtime)).toEqual([HOME, CHAT].sort())

    await archiveBotChat(runtime, bot, CHAT, null)
    expect(
      await call('bots.chats.restore', {
        bot: 'Ranger',
        chatId: CHAT,
        callerSessionId: OTHER_BOT_CHAT
      })
    ).toBe('bot_chat_other_bot')
    expect(await openIds(runtime)).toEqual([HOME])
    expect(
      await call('bots.chats.restore', { bot: 'Ranger', chatId: CHAT, callerSessionId: HOME })
    ).toMatchObject({ ok: true, closed: false })
  })
  it('takes the id `orca bot chats` prints, with its chat: prefix', async () => {
    const { runtime } = await rig()
    expect(await archiveBotChat(runtime, bot, `chat:${CHAT}`, null)).toMatchObject({
      chatId: CHAT,
      closed: true
    })
    expect(await restoreBotChat(runtime, bot, `chat:${CHAT}`)).toMatchObject({ chatId: CHAT })
  })

  it('refuses a chat whose work it cannot read, and a save that fails, leaving it open', async () => {
    const { runtime } = await rig()
    host.work = 'unknown'
    await expect(archiveBotChat(runtime, bot, CHAT, null)).rejects.toMatchObject({
      code: 'bot_chat_state_unknown'
    })
    expect(saved.archivedChats ?? []).toEqual([])
    host.work = 'idle'
    saveFails = true
    await expect(archiveBotChat(runtime, bot, CHAT, null)).rejects.toThrow('disk full')
    expect(close).toHaveBeenCalledTimes(1)
    expect(await openIds(runtime)).toEqual([HOME, CHAT].sort())
  })
})
