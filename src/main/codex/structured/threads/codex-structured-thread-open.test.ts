import { describe, expect, it, vi } from 'vitest'
import { openCodexThread } from './codex-structured-thread-open'

const policy = {
  approvalPolicy: 'never' as const,
  sandbox: 'workspace-write' as const
}

describe('openCodexThread fork path', () => {
  it('opens the new id returned by thread/fork and records its saved source', async () => {
    const request = vi.fn(async (method: string) => {
      if (method !== 'thread/fork') {
        throw new Error(`unexpected request ${method}`)
      }
      return {
        thread: { id: 'forked-new-thread', turns: [] },
        approvalPolicy: 'never',
        sandbox: {
          type: 'workspaceWrite',
          writableRoots: ['/workspace'],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true
        }
      }
    })

    await expect(
      openCodexThread(
        { request },
        {
          cwd: '/workspace',
          resumeThreadId: 'saved-thread',
          forkIfLoaded: true,
          permissionPolicy: policy
        },
        1000
      )
    ).resolves.toMatchObject({
      threadId: 'forked-new-thread',
      forkedFromThreadId: 'saved-thread'
    })
    expect(request).toHaveBeenCalledWith(
      'thread/fork',
      expect.objectContaining({ threadId: 'saved-thread' }),
      { timeoutMs: 1000 }
    )
    expect(request).not.toHaveBeenCalledWith('thread/resume', expect.anything(), expect.anything())
  })

  it('rejects a fork request that only resumed the saved id', async () => {
    const request = vi.fn(async () => ({ thread: { id: 'saved-thread', turns: [] } }))
    await expect(
      openCodexThread(
        { request },
        {
          cwd: '/workspace',
          resumeThreadId: 'saved-thread',
          forkIfLoaded: true,
          permissionPolicy: policy
        },
        1000
      )
    ).rejects.toThrow('did not fork saved thread saved-thread')
  })
})
