import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_RELEASE_IDLE_METHOD } from './agent-release-idle-method'

type ChatRecord = {
  sessionId: string
  location: { executionHostId: string }
  conversationCommand?: { command: 'clear'; phase: 'committed'; replacementSessionId: string }
}
type State = {
  resolved: unknown
  records: Map<string, ChatRecord>
  loaded: string[]
  host: boolean
  releases: boolean
}

const state = vi.hoisted((): State => ({
  resolved: null,
  records: new Map(),
  loaded: [],
  host: true,
  releases: true
}))
const release = vi.hoisted(() =>
  vi.fn(async (sessionId: string) => {
    if (state.releases) {
      state.loaded = state.loaded.filter((id) => id !== sessionId)
    }
  })
)
vi.mock('../../../agent-conversations/agent-conversation-address', () => ({
  resolveAgentConversation: async () => state.resolved
}))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () =>
      state.host ? { loadedSessionIds: () => state.loaded, releaseIdleSession: release } : null
  })
)

const ROOT = '11111111-1111-4111-8111-111111111111'
const CLEARED = '22222222-2222-4222-8222-222222222222'
const record = (sessionId: string, executionHostId = 'local'): ChatRecord => ({
  sessionId,
  location: { executionHostId }
})
const chat = (root: ChatRecord, ...rest: ChatRecord[]) => {
  state.records = new Map([root, ...rest].map((entry) => [entry.sessionId, entry]))
  state.resolved = {
    kind: 'chat',
    orcaSessionId: root.sessionId,
    record: root,
    store: { getRecord: (id: string) => state.records.get(id) ?? null }
  }
}
const call = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only `id` and nothing from the context.
  AGENT_RELEASE_IDLE_METHOD.handler({ id: ROOT } as never, { runtime: {} } as never)

afterEach(() => {
  state.resolved = null
  state.loaded = []
  state.host = true
  state.releases = true
  release.mockClear()
})

describe('agent.releaseIdle', () => {
  it('releases a loaded local chat through the host idle check, without `anyway`', async () => {
    chat(record(ROOT))
    state.loaded = [ROOT]
    expect(await call()).toEqual({ released: true, reason: 'provider-released' })
    expect(release).toHaveBeenCalledWith(ROOT)
  })

  it('releases the session a /clear continued the chat in, by the root id', async () => {
    chat(
      {
        ...record(ROOT),
        conversationCommand: { command: 'clear', phase: 'committed', replacementSessionId: CLEARED }
      },
      record(CLEARED)
    )
    state.loaded = [CLEARED]
    expect(await call()).toEqual({ released: true, reason: 'provider-released' })
    expect(release).toHaveBeenCalledWith(CLEARED)
  })

  it('reports a chat the idle check kept loaded', async () => {
    chat(record(ROOT))
    state.loaded = [ROOT]
    state.releases = false
    expect(await call()).toEqual({ released: false, reason: 'provider-still-loaded' })
  })

  it('leaves terminals, remote, unverifiable and unloaded chats alone', async () => {
    state.resolved = { kind: 'terminal', orcaSessionId: ROOT }
    expect(await call()).toEqual({ released: false, reason: 'not-local-native-chat' })
    chat(record(ROOT, 'ssh:devbox'))
    state.loaded = [ROOT]
    expect(await call()).toEqual({ released: false, reason: 'not-local-native-chat' })
    chat({
      ...record(ROOT),
      conversationCommand: { command: 'clear', phase: 'committed', replacementSessionId: CLEARED }
    })
    expect(await call()).toEqual({ released: false, reason: 'lineage-unverifiable' })
    chat(record(ROOT))
    state.loaded = []
    expect(await call()).toEqual({ released: false, reason: 'no-loaded-provider' })
    state.host = false
    expect(await call()).toEqual({ released: false, reason: 'no-loaded-provider' })
    expect(release).not.toHaveBeenCalled()
  })
})
