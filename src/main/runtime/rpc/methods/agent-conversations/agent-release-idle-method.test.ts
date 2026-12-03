import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_RELEASE_IDLE_METHOD } from './agent-release-idle-method'

const state = vi.hoisted(() => ({
  resolved: null as unknown,
  loaded: [] as string[],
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

const CHAT = '11111111-1111-4111-8111-111111111111'
const chat = (executionHostId: string) => ({
  kind: 'chat',
  orcaSessionId: CHAT,
  record: { sessionId: CHAT, location: { executionHostId } }
})
const call = () =>
  AGENT_RELEASE_IDLE_METHOD.handler({ id: CHAT } as never, { runtime: {} } as never)

afterEach(() => {
  state.resolved = null
  state.loaded = []
  state.host = true
  state.releases = true
  release.mockClear()
})

describe('agent.releaseIdle', () => {
  it('releases a loaded local chat through the host idle check, without `anyway`', async () => {
    state.resolved = chat('local')
    state.loaded = [CHAT]
    expect(await call()).toEqual({ released: true, reason: 'provider-released' })
    expect(release).toHaveBeenCalledWith(CHAT)
  })

  it('reports a chat the idle check kept loaded', async () => {
    state.resolved = chat('local')
    state.loaded = [CHAT]
    state.releases = false
    expect(await call()).toEqual({ released: false, reason: 'provider-still-loaded' })
  })

  it('leaves terminals, remote chats and unloaded chats alone', async () => {
    state.resolved = { kind: 'terminal', orcaSessionId: CHAT }
    expect(await call()).toEqual({ released: false, reason: 'not-local-native-chat' })
    state.resolved = chat('ssh:devbox')
    state.loaded = [CHAT]
    expect(await call()).toEqual({ released: false, reason: 'not-local-native-chat' })
    state.resolved = chat('local')
    state.loaded = []
    expect(await call()).toEqual({ released: false, reason: 'no-loaded-provider' })
    state.host = false
    expect(await call()).toEqual({ released: false, reason: 'no-loaded-provider' })
    expect(release).not.toHaveBeenCalled()
  })
})
