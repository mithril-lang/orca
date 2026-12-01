import { describe, expect, it, vi } from 'vitest'
import { mintBotGitHubShellToken, repositoryForBot } from './bot-github-shell-token'
import type { RpcContext } from '../runtime/rpc/core'

describe('GitHub shell-token host authorization', () => {
  it('fails closed before cloud exchange when the bot capability is absent or ended', async () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this boundary reads only the runtime fields stubbed here.
    const runtime = {
      bots: { enabled: () => true, list: () => [] },
      getConnectorCloud: () => ({ call })
    } as unknown as RpcContext['runtime']
    const context: RpcContext = {
      runtime,
      pairedDeviceId: undefined
    }
    await expect(
      mintBotGitHubShellToken({ repository: 'mithril-lang/orca' }, context)
    ).rejects.toThrow('bot chat')
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses a selected repository outside the installation', () => {
    expect(() =>
      repositoryForBot(
        { github: {}, name: 'Orca 0' },
        { installations: [{ installationId: '1', repositories: [{ fullName: 'org/a' }] }] },
        'org/b'
      )
    ).toThrow('does not include that repository')
  })
})
