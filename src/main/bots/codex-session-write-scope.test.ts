import { describe, expect, it, vi } from 'vitest'
import { codexSessionWriteScope } from './codex-session-write-scope'

describe('codexSessionWriteScope', () => {
  it('runs the scope query through Electron in Node mode', async () => {
    const runProcess = vi.fn(async () => ({
      code: 0,
      signal: null,
      stdout: JSON.stringify({
        mode: 'enforce',
        allowedRoots: ['/tmp'],
        privateTmpRoots: []
      }),
      stderr: '',
      timedOut: false
    }))

    const scope = await codexSessionWriteScope({ name: 'Acceptance Bot' }, '/tmp', 'session-1', {
      runProcess
    })

    expect(runProcess).toHaveBeenCalledWith(
      expect.objectContaining({ env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }) })
    )
    expect(scope?.roots).toEqual(['/private/tmp'])
    expect(scope?.hookCommand).toMatch(/^ELECTRON_RUN_AS_NODE=1 /)
  })
})
