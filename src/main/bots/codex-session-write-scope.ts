import { realpath as realpathAsync } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, normalize, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import type { Bot } from '../../shared/bot-types'

export type CodexSessionWriteScope = {
  mode: 'observe' | 'enforce'
  roots: string[]
  /** The bot-specific runtime hook that records every write attempt. */
  hookCommand: string
}

type CodexSessionWriteScopeDeps = {
  runProcess: (spec: ProcessSpec) => Promise<ProcessResult>
}

const WRITE_CONTROL = join(homedir(), '.orca/bots/organizer/scripts/write_control.mts')

/** Orca's executable is Electron; this environment makes it run the Node entry point. */
export function codexNodeShimEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, ELECTRON_RUN_AS_NODE: '1' }
}

/** Codex runs command hooks through sh, so a JSON string is one exact argv entry. */
function shellArg(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`
}

/** Codex rejects a symlinked writable root; use the target path the sandbox will compare. */
async function canonicalRoot(root: string): Promise<string | null> {
  try {
    return await realpathAsync(normalize(resolve(root)))
  } catch {
    return null
  }
}

/** The bot's WriteScope; absent or off leaves Codex's own permission policy unchanged. */
export async function codexSessionWriteScope(
  bot: Pick<Bot, 'name'>,
  workspace: string,
  sessionId: string,
  deps: CodexSessionWriteScopeDeps = { runProcess }
): Promise<CodexSessionWriteScope | null> {
  let output: string
  try {
    const result = await deps.runProcess({
      program: process.execPath,
      args: [
        WRITE_CONTROL,
        'scope',
        '--bot',
        bot.name,
        '--session',
        sessionId,
        '--cwd',
        workspace,
        '--json'
      ],
      env: codexNodeShimEnvironment(process.env),
      timeoutMs: 5_000,
      maxOutputBytes: 64 * 1024
    })
    if (result.code !== 0) {
      return null
    }
    output = result.stdout
  } catch {
    return null
  }
  try {
    const scope: unknown = JSON.parse(output)
    if (!isUnknownRecord(scope)) {
      return null
    }
    const { allowedRoots, privateTmpRoots, mode } = scope
    if (mode !== 'observe' && mode !== 'enforce') {
      return null
    }
    const roots = [
      ...(Array.isArray(allowedRoots) ? allowedRoots : []),
      ...(Array.isArray(privateTmpRoots) ? privateTmpRoots : [])
    ].flatMap((root) => (typeof root === 'string' && root.startsWith('/') ? [root] : []))
    const canonical = (await Promise.all(roots.map(canonicalRoot))).flatMap((root) => root ?? [])
    return canonical.length
      ? {
          mode,
          roots: [...new Set(canonical)],
          hookCommand: `ELECTRON_RUN_AS_NODE=1 ${[
            process.execPath,
            WRITE_CONTROL,
            'hook',
            '--agent',
            'codex',
            '--bot',
            bot.name
          ]
            .map(shellArg)
            .join(' ')}`
        }
      : null
  } catch {
    return null
  }
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
