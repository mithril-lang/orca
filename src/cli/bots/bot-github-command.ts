import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { redactString } from '../../shared/observability/redactor'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  BOT_TOOLS_TOKEN_ENV,
  ORCA_AGENT_SESSION_ID_ENV
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type TokenResult = { token: string; expiresAt: string; repository: string }
type CommandOptions = {
  client: Pick<RuntimeClient, 'call'>
  cwd: string
  repository: string
  command: string
  env: NodeJS.ProcessEnv
  spawnImpl?: (command: string, args: string[], options: SpawnOptions) => ChildProcess
  makeTempDir?: () => Promise<string>
  stdout?: { write(chunk: string | Uint8Array): unknown }
  stderr?: { write(chunk: string | Uint8Array): unknown }
}

function createTokenRedactingWriter(
  sink: { write(chunk: string | Uint8Array): unknown },
  token: string
): { write(chunk: string | Uint8Array): void; end(): void } {
  let pending = ''
  const replacement = '[redacted:github-installation-token]'
  const redact = (text: string) => redactString(text).split(token).join(replacement)
  return {
    write(chunk) {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      pending += text
      if (pending.includes(token)) {
        pending = pending.split(token).join(replacement)
      }
      const flushThrough = pending.length - Math.max(0, token.length - 1)
      if (flushThrough > 0) {
        sink.write(redact(pending.slice(0, flushThrough)))
        pending = pending.slice(flushThrough)
      }
    },
    end() {
      if (pending) {
        sink.write(redact(pending))
        pending = ''
      }
    }
  }
}

function readBotIdentity(env: NodeJS.ProcessEnv): {
  botToken: string
  callerSessionId?: string
} {
  const botToken = env[BOT_TOOLS_TOKEN_ENV]?.trim()
  if (!botToken) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Run this from a GitHub-enabled VKE bot chat so Orca can authenticate the bot.'
    )
  }
  return {
    botToken,
    ...(env[ORCA_AGENT_SESSION_ID_ENV]?.trim()
      ? { callerSessionId: env[ORCA_AGENT_SESSION_ID_ENV]!.trim() }
      : {})
  }
}

/** A helper that never contains the token; Git reads it from the inherited environment. */
const ASKPASS_SOURCE = `#!/bin/sh
case "$1" in
  *Username*) printf '%s\n' x-access-token ;;
  *Password*) printf '%s\n' "$GH_TOKEN" ;;
esac
`

export async function runWithBotGitHubToken(args: CommandOptions): Promise<{
  exitCode: number | null
  signal: NodeJS.Signals | null
}> {
  const identity = readBotIdentity(args.env)
  const response = await args.client.call<TokenResult>('bots.github.shellToken', {
    repository: args.repository,
    ...identity
  })
  const token = response.result.token
  if (!token || Date.parse(response.result.expiresAt) <= Date.now()) {
    throw new RuntimeClientError('invalid_argument', 'GitHub returned no usable shell token.')
  }
  if (response.result.repository.toLowerCase() !== args.repository.toLowerCase()) {
    throw new RuntimeClientError(
      'invalid_argument',
      'GitHub returned a token for another repository.'
    )
  }

  const directory = await (args.makeTempDir ?? (() => mkdtemp(join(tmpdir(), 'orca-gh-'))))()
  const askpass = join(directory, 'askpass.sh')
  await writeFile(askpass, ASKPASS_SOURCE, { encoding: 'utf8', mode: 0o700 })
  await chmod(askpass, 0o700)
  try {
    const childEnv = { ...args.env }
    delete childEnv[BOT_TOOLS_TOKEN_ENV]
    delete childEnv[ORCA_AGENT_SESSION_ID_ENV]
    const command = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
    const commandArgs =
      process.platform === 'win32' ? ['/d', '/s', '/c', args.command] : ['-c', args.command]
    const child = (args.spawnImpl ?? spawnHosted)(command, commandArgs, {
      cwd: args.cwd,
      env: {
        ...childEnv,
        GH_TOKEN: token,
        GIT_ASKPASS: askpass,
        GIT_TERMINAL_PROMPT: '0'
      } satisfies NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const stdout = args.stdout ?? process.stdout
    const stderr = args.stderr ?? process.stderr
    const stdoutWriter = createTokenRedactingWriter(stdout, token)
    const stderrWriter = createTokenRedactingWriter(stderr, token)
    child.stdout?.on('data', (chunk: string | Uint8Array) => stdoutWriter.write(chunk))
    child.stderr?.on('data', (chunk: string | Uint8Array) => stderrWriter.write(chunk))
    child.stdout?.once('end', () => stdoutWriter.end())
    child.stderr?.once('end', () => stderrWriter.end())
    return await new Promise((resolve, reject) => {
      child.once('error', (error) =>
        reject(new RuntimeClientError('invalid_argument', redactString(error.message)))
      )
      child.once('close', (exitCode, signal) => {
        stdoutWriter.end()
        stderrWriter.end()
        resolve({ exitCode, signal })
      })
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export const BOT_GITHUB_COMMAND_HANDLER: CommandHandler = async ({ flags, client, cwd, json }) => {
  const repository = getRequiredStringFlag(flags, 'repository')
  const command = getRequiredStringFlag(flags, 'command')
  const result = await runWithBotGitHubToken({ client, cwd, repository, command, env: process.env })
  const summary = {
    command: 'github shell-run',
    exitCode: result.exitCode,
    signal: result.signal
  }
  console.log(
    json
      ? JSON.stringify({ ok: true, result: summary }, null, 2)
      : result.exitCode === 0
        ? 'GitHub command completed.'
        : `GitHub command exited ${result.exitCode ?? 'without a status'}.`
  )
  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode ?? 1
  }
}

function spawnHosted(command: string, args: string[], options: SpawnOptions): ChildProcess {
  return spawnProcess({
    program: command,
    args,
    ...(typeof options.cwd === 'string' ? { cwd: options.cwd } : {}),
    env: options.env,
    stdio: options.stdio
  })
}
