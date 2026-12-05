import { describe, expect, it } from 'vitest'
import { codexTurnPermission } from './codex-structured-turn-permission'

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
})
