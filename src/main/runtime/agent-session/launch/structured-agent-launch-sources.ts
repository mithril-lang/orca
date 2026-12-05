import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { PrepareNativeChatVisuals } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { StructuredAgentAdapterContext } from '../installation/structured-agent-runtime-registration-types'
import { createNativeChatVisualsDelivery } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { CodexSessionWriteScope } from '../../../bots/codex-session-write-scope'

/** Where a launch's shared inputs come from. */
export type StructuredAgentLaunchSources = {
  store: Pick<
    AgentSessionRecordStore,
    'selectWritableRecord' | 'requireWritableRecord' | 'pinLaunchDirectory'
  >
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveBaseEnvironment: () => Promise<Record<string, string>>
  resolveAgentEnvironment: (agent: string) => Promise<Record<string, string>>
  resolveAgentLaunchEnv?: (agent: string) => Record<string, string>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  prepareVisuals?: PrepareNativeChatVisuals
  resolveInstructions?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    linkedSkills: string | null,
    eachStart: boolean
  ) => Promise<string | null>
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
  readOnlySession?: (sessionId: string) => ReadOnlySessionMode | null
  resolveCodexWriteScope?: (
    record: AgentSessionRecord,
    launchDirectory: string
  ) => Promise<CodexSessionWriteScope | null>
  prepareLaunch?: (record: AgentSessionRecord, launchDirectory: string) => Promise<void>
  resolveToolServers?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    relays: boolean
  ) => Promise<SessionMcpTools>
  resolveLinkedSkills?: (record: AgentSessionRecord) => Promise<LinkedSkills>
  reportLinkedSkills?: (sessionId: string, linkedSkills: string | null) => void
}

/** The shared launch inputs of the runtime an agent's adapter is built in. */
export function structuredAgentLaunchSources(
  context: Pick<StructuredAgentAdapterContext, 'deps' | 'store' | 'environment'>
): StructuredAgentLaunchSources {
  const { deps } = context
  return {
    store: context.store,
    resolveWorkspacePath: deps.resolveWorkspacePath,
    resolveBaseEnvironment: context.environment.resolveBaseEnvironment,
    resolveAgentEnvironment: context.environment.resolveAgentEnvironment,
    refreshAfterMissingProgram: context.environment.refreshAfterMissingProgram,
    ...(deps.resolveAgentLaunchEnv ? { resolveAgentLaunchEnv: deps.resolveAgentLaunchEnv } : {}),
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {}),
    ...(deps.resolveSessionInstructions
      ? { resolveInstructions: deps.resolveSessionInstructions }
      : {}),
    ...(deps.readOnlySession ? { readOnlySession: deps.readOnlySession } : {}),
    ...(deps.resolveSessionCodexWriteScope
      ? { resolveCodexWriteScope: deps.resolveSessionCodexWriteScope }
      : {}),
    ...(deps.resolveSessionToolServers
      ? { resolveToolServers: deps.resolveSessionToolServers }
      : {}),
    ...(deps.prepareSessionLaunch ? { prepareLaunch: deps.prepareSessionLaunch } : {}),
    ...(deps.resolveSessionLinkedSkills
      ? { resolveLinkedSkills: deps.resolveSessionLinkedSkills }
      : {}),
    ...(deps.reportSessionLinkedSkills
      ? { reportLinkedSkills: deps.reportSessionLinkedSkills }
      : {}),
    ...(deps.nativeChatVisuals
      ? {
          prepareVisuals: createNativeChatVisualsDelivery({
            stateDirectory: deps.stateDirectory,
            logger: deps.logger,
            isEnabled: deps.nativeChatVisuals.isEnabled
          })
        }
      : {})
  }
}
