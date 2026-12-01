import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from './bot.test-fixture'
import { BOT_GITHUB_METHODS } from '../runtime/rpc/methods/bots-github'

const calls = vi.hoisted((): { path: string; body: unknown }[] => [])
const completeToken = 'complete-transport-proven-bot-token'
vi.mock('./tool-relay/bot-tool-relay', () => ({
  botToolRelay: {
    botOf: (token: string) => (token === 'complete-transport-proven-bot-token' ? 'orca-0' : null)
  }
}))
vi.mock('./bot-session-tabs', () => ({
  botOfSession: (bots: { list: () => Bot[] }, sessionId: string) =>
    bots.list().find((bot) => `chat-${bot.id}` === sessionId) ?? null
}))

function callShellToken(bots: Bot[], params: unknown, signedOut = false) {
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    bots: { enabled: () => true, list: () => bots },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    getConnectorCloud: () =>
      signedOut
        ? null
        : {
            call: async (
              path: string,
              body: unknown,
              schema: { parse: (value: unknown) => unknown }
            ) => {
              calls.push({ path, body })
              if (path.endsWith('/state')) {
                return {
                  ok: true,
                  status: 200,
                  value: {
                    installUrl: 'https://github.com/apps/orca-bots/installations/new',
                    account: { userId: '1', login: 'acme' },
                    installations: [
                      {
                        installationId: '184871819',
                        accountLogin: 'mithril-lang',
                        repositories: [{ fullName: 'mithril-lang/orca' }]
                      }
                    ],
                    defaultBotId: null
                  }
                }
              }
              const value = {
                token: 'installation-token-not-printed',
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
                repository: 'mithril-lang/orca'
              }
              schema.parse(value)
              return { ok: true, status: 200, value }
            }
          }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this boundary reads only the runtime fields stubbed above.
  const service: OrcaRuntimeService = runtime as unknown as OrcaRuntimeService
  const method = BOT_GITHUB_METHODS.find((entry) => entry.name === 'bots.github.shellToken')!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parsed params are exactly the selected method's declared contract.
  return method.handler(method.params.parse(params) as never, {
    runtime: service,
    pairedDeviceId: undefined
  })
}

describe('bots.github.shellToken over the host RPC', () => {
  it('accepts only the complete capability token and scopes the exchange to its bot', async () => {
    calls.length = 0
    const bots = [makeTestBot({ id: 'orca-0', name: 'Orca 0', github: {} })]
    await expect(
      callShellToken(bots, {
        repository: 'mithril-lang/orca',
        botToken: completeToken.slice(0, -1)
      })
    ).rejects.toThrow('Orca token has ended')
    expect(calls).toEqual([])
    const accepted = await callShellToken(bots, {
      repository: 'mithril-lang/orca',
      botToken: completeToken,
      callerSessionId: 'chat-orca-0'
    })
    expect(accepted).toMatchObject({ repository: 'mithril-lang/orca' })
    expect(calls.map((entry) => entry.path)).toEqual([
      '/v1/connector/github/state',
      '/v1/connector/github/shell-tokens'
    ])
    expect(calls[1]?.body).toEqual({ v: 1, repository: 'mithril-lang/orca' })
  })

  it('refuses a session from another bot and a repository outside the installation', async () => {
    calls.length = 0
    const bots = [
      makeTestBot({ id: 'orca-0', name: 'Orca 0', github: {} }),
      makeTestBot({ id: 'other', name: 'Other', github: {} })
    ]
    await expect(
      callShellToken(bots, {
        repository: 'mithril-lang/orca',
        botToken: completeToken,
        callerSessionId: 'chat-other'
      })
    ).rejects.toThrow('active bot chat')
    await expect(
      callShellToken(bots, { repository: 'mithril-lang/mithril-fund', botToken: completeToken })
    ).rejects.toThrow('does not include that repository')
    expect(calls.map((entry) => entry.path)).toEqual(['/v1/connector/github/state'])
  })
})
