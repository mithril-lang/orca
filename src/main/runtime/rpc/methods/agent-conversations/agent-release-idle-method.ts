import { defineMethod } from '../../core'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AgentShowParams } from '../../../../../shared/rpc-contract/agent-conversation-params'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { resolveLineageRunningSession } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'

export type AgentReleaseIdleResult = {
  released: boolean
  reason:
    | 'not-local-native-chat'
    | 'lineage-unverifiable'
    | 'no-loaded-provider'
    | 'provider-released'
    | 'provider-still-loaded'
}

/** `orca agent release-idle`: stops an idle local chat's provider; it mutates, unlike agent.list/show/read.
 *  Any workspace caller may ask for any local chat only because the effect is reversible: the host's
 *  idle check keeps a viewed, Never-stop or working chat (no `anyway` here), and the next message
 *  resumes the same conversation. Keep both true, or scope the caller, before widening it. */
export const AGENT_RELEASE_IDLE_METHOD = defineMethod({
  name: 'agent.releaseIdle',
  permission: 'workspace',
  params: AgentShowParams,
  handler: async (params, { runtime }): Promise<AgentReleaseIdleResult> => {
    const resolved = await resolveAgentConversation(runtime, params.id)
    if (resolved.kind !== 'chat') {
      return { released: false, reason: 'not-local-native-chat' }
    }
    // The ID users pass is the /clear root; the provider runs the session that continues it now.
    const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
    if (running.kind === 'unverifiable') {
      return { released: false, reason: 'lineage-unverifiable' }
    }
    if (running.kind === 'other-host') {
      return { released: false, reason: 'not-local-native-chat' }
    }
    const { sessionId } = running
    const host = getStructuredAgentSessionHost()
    if (!host?.loadedSessionIds().includes(sessionId)) {
      return { released: false, reason: 'no-loaded-provider' }
    }
    await host.releaseIdleSession(sessionId)
    const released = !host.loadedSessionIds().includes(sessionId)
    return { released, reason: released ? 'provider-released' : 'provider-still-loaded' }
  }
})
