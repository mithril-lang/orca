import { describe, expect, it } from 'vitest'
import {
  codexRunningPermissionMode,
  codexTurnPermission
} from './codex-structured-turn-permission'
import { codexWriteScopePermissionState } from '../launch/codex-structured-write-scope-policy'

const writeScopeSandbox = {
  type: 'workspaceWrite' as const,
  writableRoots: ['/workspace'],
  networkAccess: false,
  excludeTmpdirEnvVar: true,
  excludeSlashTmp: true
}

function writeScopePermissions(
  acquiredMode: 'ask' | 'auto' | 'full-access',
  writeScopeMode: 'observe' | 'enforce' = 'enforce'
) {
  return {
    acquiredMode,
    appliedMode: acquiredMode,
    launchSandboxIntact: true,
    cwd: '/workspace',
    writeScopeMode,
    writeScopeSandbox
  }
}

function transition(
  permissions: ReturnType<typeof writeScopePermissions>,
  mode: 'ask' | 'auto' | 'full-access'
) {
  const session = { connection: { request: async () => ({}) }, permissions }
  const policy = codexTurnPermission(session, mode)
  permissions.appliedMode = mode
  return policy
}

describe('codexTurnPermission', () => {
  // A managed policy that allows only auto_review rejects an explicit `user` reviewer on turn/start.
  it('leaves the reviewer to Codex in Full access', () => {
    const connection = { request: async () => ({}) }
    expect(codexTurnPermission({ connection }, 'full-access')).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' }
    })
  })

  it('keeps a WriteScope root policy intact across a Full access turn choice', () => {
    const connection = { request: async () => ({}) }
    expect(
      codexTurnPermission(
        {
          connection,
          permissions: {
            acquiredMode: 'full-access',
            launchSandboxIntact: true,
            cwd: '/workspace',
            writeScopeSandbox: {
              type: 'workspaceWrite',
              writableRoots: ['/workspace'],
              networkAccess: false,
              excludeTmpdirEnvVar: true,
              excludeSlashTmp: true
            }
          }
        },
        'full-access'
      )
    ).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: ['/workspace'],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true
      }
    })
  })

  it('keeps an enforce WriteScope through Full access and back', () => {
    const permissions = writeScopePermissions('auto')

    const fullAccess = transition(permissions, 'full-access')
    expect(fullAccess).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: writeScopeSandbox
    })
    expect(
      codexRunningPermissionMode(
        new Map([
          [
            'session',
            { permissions } as Parameters<typeof codexRunningPermissionMode>[0] extends
              ReadonlyMap<string, infer Session>
              ? Session
              : never
          ]
        ])
      )('session')
    ).toBe('full-access')
    expect(permissions.launchSandboxIntact).toBe(true)

    const backToEnforce = transition(permissions, 'auto')
    expect(backToEnforce).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: writeScopeSandbox
    })
    expect(permissions.launchSandboxIntact).toBe(true)
  })

  it('keeps an observe WriteScope audit hook through Full access and back', () => {
    const permissions = writeScopePermissions('full-access', 'observe')
    permissions.writeScopeSandbox = undefined as never

    const ask = transition(permissions, 'ask')
    expect(ask).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' }
    })
    expect(permissions.launchSandboxIntact).toBe(true)

    const backToObserve = transition(permissions, 'full-access')
    expect(backToObserve).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' }
    })
    expect(permissions.launchSandboxIntact).toBe(true)
  })

  it('does not let Full access widen an enforce WriteScope', () => {
    const permissions = writeScopePermissions('auto')
    const policy = codexTurnPermission(
      { connection: { request: async () => ({}) }, permissions },
      'full-access'
    )

    expect(policy.approvalPolicy).toBe('never')
    expect(policy.sandboxPolicy).toEqual(writeScopeSandbox)
    expect(policy.sandboxPolicy).not.toEqual({ type: 'dangerFullAccess' })
    expect(permissions.launchSandboxIntact).toBe(true)
  })

  it('builds a fresh enforce scope and preserves it after a Full access choice', () => {
    const launch = {
      command: 'codex',
      args: ['app-server'],
      cwd: '/workspace',
      codexHome: null,
      resumeThreadId: null,
      permissionPolicy: { approvalPolicy: 'never' as const, sandbox: 'workspace-write' as const },
      threadConfig: {
        'sandbox_workspace_write.writable_roots': ['/workspace']
      }
    }
    const permissions = codexWriteScopePermissionState(launch, 'ask', {
      sandbox: writeScopeSandbox
    })
    const policy = codexTurnPermission(
      { connection: { request: async () => ({}) }, permissions },
      'full-access'
    )

    expect(permissions.writeScopeMode).toBe('enforce')
    expect(policy.sandboxPolicy).toEqual(writeScopeSandbox)
    expect(permissions.launchSandboxIntact).toBe(true)
  })

  it('builds a fresh observe scope without claiming scoped OS roots', () => {
    const launch = {
      command: 'codex',
      args: ['app-server'],
      cwd: '/workspace',
      codexHome: null,
      resumeThreadId: null,
      permissionPolicy: {
        approvalPolicy: 'never' as const,
        sandbox: 'danger-full-access' as const
      },
      threadConfig: {
        'sandbox_workspace_write.writable_roots': ['/workspace']
      }
    }
    const permissions = codexWriteScopePermissionState(launch, 'full-access', {
      sandbox: { type: 'dangerFullAccess' }
    })
    const policy = codexTurnPermission(
      { connection: { request: async () => ({}) }, permissions },
      'full-access'
    )

    expect(permissions.writeScopeMode).toBe('observe')
    expect(permissions.writeScopeSandbox).toBeUndefined()
    expect(policy.sandboxPolicy).toEqual({ type: 'dangerFullAccess' })
  })
})
