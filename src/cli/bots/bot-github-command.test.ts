import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { PassThrough } from 'node:stream'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { runWithBotGitHubToken } from './bot-github-command'
import { BOT_TOOLS_TOKEN_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

function child(): ChildProcess {
  const proc = new EventEmitter()
  setImmediate(() => proc.emit('close', 0, null))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the command runner reads only close/error plus the streams set by the test.
  return proc as unknown as ChildProcess
}

describe('GitHub shell command handoff', () => {
  it('passes the installation token only in the child env and never in argv', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-gh-command-test-'))
    let askpassSource = ''
    const output: string[] = []
    const spawn = vi.fn((spec: ProcessSpec) => {
      const askpass = spec.env?.GIT_ASKPASS ?? ''
      askpassSource = readFileSync(askpass, 'utf8')
      const proc = child()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      proc.stdout = stdout
      proc.stderr = stderr
      setImmediate(() => {
        stdout.emit('data', 'token ghs_short_')
        stdout.emit('data', 'lived_secret')
        stderr.emit('data', 'failed with ghs_short_lived_secret')
        stdout.emit('end')
        stderr.emit('end')
      })
      return proc
    })
    try {
      const result = await runWithBotGitHubToken({
        client: {
          call: vi.fn().mockResolvedValue({
            result: {
              token: 'ghs_short_lived_secret',
              // ast-grep-ignore: test-no-wall-clock -- Token validity is checked against the process clock.
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              repository: 'mithril-lang/mithril-fund'
            }
          })
        },
        cwd: '/repo',
        repository: 'mithril-lang/mithril-fund',
        command: 'gh pr view 3946',
        env: { [BOT_TOOLS_TOKEN_ENV]: 'bot-capability' },
        spawnImpl: spawn,
        makeTempDir: async () => directory,
        stdout: { write: (chunk) => output.push(String(chunk)) },
        stderr: { write: (chunk) => output.push(String(chunk)) }
      })
      expect(result).toEqual({ exitCode: 0, signal: null })
      expect(spawn).toHaveBeenCalledOnce()
      const [spec] = spawn.mock.calls[0]
      const argv = spec.args ?? []
      const options = spec
      expect(JSON.stringify(argv)).not.toContain('ghs_short_lived_secret')
      expect(options).toMatchObject({ env: { GH_TOKEN: 'ghs_short_lived_secret' } })
      expect(JSON.stringify(options)).not.toContain('bot-capability')
      expect(askpassSource).not.toContain('ghs_short_lived_secret')
      expect(output.join('')).toContain('[redacted:github-installation-token]')
      expect(output.join('')).not.toContain('ghs_short_lived_secret')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('fails closed without the bot capability', async () => {
    await expect(
      runWithBotGitHubToken({
        client: { call: vi.fn() },
        cwd: '/repo',
        repository: 'mithril-lang/orca',
        command: 'gh pr view 1',
        env: {}
      })
    ).rejects.toThrow('bot chat')
  })

  it('refuses an expired or differently scoped token', async () => {
    const client = {
      call: vi.fn().mockResolvedValue({
        result: {
          token: 'expired',
          // ast-grep-ignore: test-no-wall-clock -- Expiry verification intentionally uses the process clock.
          expiresAt: new Date(Date.now() - 1).toISOString(),
          repository: 'mithril-lang/orca'
        }
      })
    }
    await expect(
      runWithBotGitHubToken({
        client,
        cwd: '/repo',
        repository: 'mithril-lang/orca',
        command: 'true',
        env: { [BOT_TOOLS_TOKEN_ENV]: 'bot-capability' }
      })
    ).rejects.toThrow('no usable shell token')
  })
})
