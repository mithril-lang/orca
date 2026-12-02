import { defineMethod } from '../../core'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  AgentListParams,
  AgentReadParams,
  AgentShowParams
} from '../../../../../shared/rpc-contract/agent-conversation-params'
import type {
  AgentListResult,
  AgentReadResult,
  AgentShowResult
} from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import {
  agentConversationPlaces,
  projectAgentConversationList
} from '../../../agent-conversations/agent-conversation-list'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { readAgentConversation } from '../../../agent-conversations/agent-conversation-read'

// Listing reads every workspace's open agents, so no workspace page may hide one.
const AGENT_LIST_WORKTREE_LIMIT = 10_000

/** `orca agent list/show/read`: agents by their Orca session ID, chats and terminals alike.
 *  Read-only: none of these sends to, starts or wakes an agent. */
export const AGENT_CONVERSATION_METHODS = [
  defineMethod({
    name: 'agent.list',
    permission: 'workspace',
    params: AgentListParams,
    handler: async (params, { runtime }): Promise<AgentListResult> =>
      projectAgentConversationList(
        await runtime.getWorktreePs(AGENT_LIST_WORKTREE_LIMIT, true, false, params.worktreeId),
        params
      )
  }),
  defineMethod({
    name: 'agent.show',
    permission: 'workspace',
    params: AgentShowParams,
    handler: async (params, { runtime }): Promise<AgentShowResult> => {
      const resolved = await resolveAgentConversation(runtime, params.id)
      return {
        orcaSessionId: resolved.orcaSessionId,
        kind: resolved.kind,
        places: await agentConversationPlaces(runtime, resolved)
      }
    }
  }),
  defineMethod({
    name: 'agent.releaseIdle',
    permission: 'workspace',
    params: AgentShowParams,
    handler: async (params, { runtime }) => {
      const resolved = await resolveAgentConversation(runtime, params.id)
      if (resolved.kind !== 'chat' || resolved.record.location.executionHostId !== 'local') {
        return { released: false, reason: 'not-local-native-chat' }
      }
      const { sessionId } = resolved.record
      const host = getStructuredAgentSessionHost()
      if (!host?.loadedSessionIds().includes(sessionId)) {
        return { released: false, reason: 'no-loaded-provider' }
      }
      await host.releaseIdleSession(sessionId)
      const released = !host.loadedSessionIds().includes(sessionId)
      return { released, reason: released ? 'provider-released' : 'provider-still-loaded' }
    }
  }),
  defineMethod({
    name: 'agent.read',
    permission: 'workspace',
    params: AgentReadParams,
    handler: async (params, ctx): Promise<AgentReadResult> =>
      readAgentConversation(ctx, await resolveAgentConversation(ctx.runtime, params.id), params)
  })
]
