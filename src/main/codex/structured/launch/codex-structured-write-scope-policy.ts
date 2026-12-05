import type { CodexSandboxPolicy } from './codex-structured-sandbox-policy'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  CodexSession,
  CodexStructuredLaunch
} from '../session-lifecycle/codex-structured-session-state'

type CodexWriteScopeLaunch = {
  permissionPolicy?: { sandbox: string }
  threadConfig?: Record<string, unknown>
}

const WRITABLE_ROOTS_KEY = 'sandbox_workspace_write.writable_roots'

/** The turn policy that keeps a per-thread bot WriteScope effective after its initial open. */
export function codexWriteScopeSandbox(
  threadConfig: Record<string, unknown> | undefined
): CodexSandboxPolicy {
  const roots = threadConfig?.[WRITABLE_ROOTS_KEY]
  return {
    type: 'workspaceWrite',
    writableRoots: Array.isArray(roots)
      ? roots.filter((root): root is string => typeof root === 'string')
      : [],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true
  }
}

/** A manage WriteScope applies its exact roots on the first turn, not the selected Full access.
 *  Observe keeps Full access so its hook can measure would-denies without the OS root wall. */
export function codexWriteScopeTurnSandbox(
  launch: CodexWriteScopeLaunch
): CodexSandboxPolicy | undefined {
  return launch.permissionPolicy?.sandbox === 'workspace-write'
    ? codexWriteScopeSandbox(launch.threadConfig)
    : undefined
}

export function codexWriteScopePermissions(
  launch: CodexStructuredLaunch
): Pick<NonNullable<CodexSession['permissions']>, 'writeScopeMode' | 'writeScopeSandbox'> {
  const writeScopeSandbox = codexWriteScopeTurnSandbox(launch)
  const writeScopeMode =
    launch.permissionPolicy?.sandbox === 'workspace-write'
      ? ('enforce' as const)
      : launch.permissionPolicy?.sandbox === 'danger-full-access'
        ? ('observe' as const)
        : undefined
  return {
    ...(writeScopeMode ? { writeScopeMode } : {}),
    ...(writeScopeSandbox ? { writeScopeSandbox } : {})
  }
}

export function codexWriteScopePermissionState(
  launch: CodexStructuredLaunch,
  acquiredMode: AgentChatPermissionChoice,
  opened: { sandbox?: CodexSandboxPolicy }
): NonNullable<CodexSession['permissions']> {
  return {
    ...codexWriteScopePermissions(launch),
    acquiredMode,
    ...(opened.sandbox ? { acquiredSandbox: opened.sandbox } : {}),
    launchSandboxIntact: true,
    cwd: launch.cwd,
    ...(launch.visuals ? { visualsFolder: launch.visuals.folder } : {})
  }
}
