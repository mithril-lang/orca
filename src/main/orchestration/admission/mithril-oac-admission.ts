import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  AdmissionEnforcement,
  AdmissionEvidence
} from '../../../shared/orchestration/admission/admission-evidence'
import { admissionEnforcement } from '../../../shared/orchestration/admission/admission-evidence'

const MAX_EVIDENCE_OUTPUT = 8_000
const DEFAULT_TIMEOUT_MS = 90_000

export const ORCA_ADMISSION_BOT = 'Platform Engineering'

export type AdmissionRequest = {
  /** One of Orca's home directories, or a checkout/workspace path. */
  paths: readonly string[]
  /** Defaults to the Platform Engineering identity that owns the Orca hook. */
  bot?: string
  /** Stable caller identity; the CLI accepts an Orca session id, not a bot record id. */
  actorSessionId?: string
  needs?: readonly string[]
  spawnsWorkers?: boolean
  running?: boolean
  needsInference?: boolean
  item?: string
  dispatch?: string
  actor?: 'bot' | 'worker' | 'session'
}

type AdmissionCommandResult = {
  exitCode: number | null
  stdout: string
  stderr: string
  error: string | null
}

export type AdmissionRunner = (
  request: AdmissionRequest,
  enforcement: AdmissionEnforcement
) => Promise<AdmissionEvidence>

export class AdmissionRefusedError extends Error {
  constructor(readonly evidence: AdmissionEvidence) {
    super(admissionRefusalMessage(evidence))
    this.name = 'AdmissionRefusedError'
  }
}

const tail = (value: string): string => value.slice(-MAX_EVIDENCE_OUTPUT)

/** A binary path is already executable; an explicit CLI is a source entry for Node. */
function nodeInvocation(options: { executable?: string; cli?: string }): {
  executable: string
  args: string[]
} {
  const explicitBinary = options.executable ?? process.env.MITHRIL_OAC
  const explicitCli = options.cli ?? process.env.MITHRIL_OAC_CLI
  if (explicitBinary && !explicitCli) {
    return { executable: explicitBinary, args: [] }
  }
  if (explicitCli) {
    const electron = Boolean(process.versions.electron)
    return {
      executable: process.execPath,
      args: electron ? ['--run-as-node', explicitCli] : [explicitCli]
    }
  }
  return { executable: 'mithril-oac', args: [] }
}

async function execute(
  executable: string,
  args: readonly string[],
  timeoutMs: number
): Promise<AdmissionCommandResult> {
  try {
    const result = await runProcess({
      program: executable,
      args,
      timeoutMs,
      maxOutputBytes: 8 * 1024 * 1024,
      killOnOutputLimit: true
    })
    const error = result.outputTruncated
      ? 'admission output exceeded its capture limit'
      : result.timedOut
        ? `admission timed out after ${timeoutMs}ms`
        : result.signal
          ? `admission terminated by ${result.signal}`
          : null
    return {
      exitCode: error ? null : result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      error
    }
  } catch (error) {
    return {
      exitCode: null,
      stdout: '',
      stderr: '',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/** The only Orca-side interpreter for the shared admission contract. */
export function createMithrilOacAdmissionRunner(
  options: {
    executable?: string
    cli?: string
    timeoutMs?: number
  } = {}
): AdmissionRunner {
  const invocation = nodeInvocation(options)
  const executable = invocation.executable
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return async (request, enforcement) => {
    const startedAt = Date.now()
    if (enforcement === 'off') {
      return skippedAdmission(startedAt)
    }
    const args = [
      ...invocation.args,
      'act',
      'admit-precheck',
      '--bot',
      request.bot ?? ORCA_ADMISSION_BOT,
      '--actor',
      request.actor ?? 'worker',
      ...(request.actorSessionId ? ['--session', request.actorSessionId] : []),
      ...request.paths.flatMap((path) => ['--path', path]),
      ...(request.needs ?? []).flatMap((need) => ['--needs', need]),
      ...(request.spawnsWorkers ? ['--spawns-workers'] : []),
      ...(request.running ? ['--running'] : []),
      ...(request.needsInference ? ['--needs-inference'] : []),
      ...(request.item ? ['--item', request.item] : []),
      ...(request.dispatch ? ['--dispatch', request.dispatch] : [])
    ]
    const ran = await execute(executable, args, timeoutMs)
    const completedAt = Date.now()
    const parsed = parseAdmissionOutput(ran.stdout)
    const decision =
      parsed?.decision === 'admit' || parsed?.decision === 'defer' || parsed?.decision === 'refuse'
        ? parsed.decision
        : 'unavailable'
    return {
      exitCode: ran.exitCode,
      admitted: ran.exitCode === 0 && decision === 'admit',
      enforcement,
      decision,
      rule: typeof parsed?.rule === 'string' ? parsed.rule : null,
      stdoutTail: tail(ran.stdout),
      stderrTail: tail(ran.stderr),
      startedAt,
      completedAt,
      error: ran.error
    }
  }
}

const AdmissionVerdict = lazyZodSchema(() =>
  z.object({ decision: z.unknown().optional(), rule: z.unknown().optional() })
)

/** `mithril-oac` pretty-prints one JSON object, read across arbitrary preceding/log lines. */
export function parseAdmissionOutput(stdout: string): {
  decision?: unknown
  rule?: unknown
} | null {
  const lines = stdout.trim().split(/\r?\n/gu)
  const starts = lines.flatMap((line, index) => (/^\s*\{/u.test(line) ? [index] : []))
  for (const start of starts.toReversed()) {
    try {
      const parsed: unknown = JSON.parse(lines.slice(start).join('\n'))
      const verdict = AdmissionVerdict.safeParse(parsed)
      if (verdict.success) {
        return verdict.data
      }
    } catch {
      // Earlier log output is expected; no line is promised to be JSON.
    }
  }
  return null
}

function skippedAdmission(at: number): AdmissionEvidence {
  return {
    exitCode: null,
    admitted: false,
    enforcement: 'off',
    decision: 'unavailable',
    rule: null,
    stdoutTail: '',
    stderrTail: '',
    startedAt: at,
    completedAt: at,
    error: null
  }
}

export const mithrilOacAdmissionRunner: AdmissionRunner = createMithrilOacAdmissionRunner()

export function admissionRefusalMessage(evidence: AdmissionEvidence): string {
  const cause = evidence.error ?? evidence.rule ?? evidence.decision
  return `Ontology admission did not admit this launch (exit ${evidence.exitCode ?? 'unknown'}: ${cause}).`
}

export type BotTurnAdmissionInput = {
  botId: string
  botName: string
  path: string
  sessionId: string
}

export type BotTurnAdmission = (input: BotTurnAdmissionInput) => Promise<AdmissionEvidence>

export async function admitBotTurn(
  runner: AdmissionRunner,
  input: BotTurnAdmissionInput,
  enforcement: AdmissionEnforcement = admissionEnforcement()
): Promise<AdmissionEvidence> {
  const evidence = await runner(
    {
      bot: input.botName,
      actor: 'bot',
      actorSessionId: input.sessionId,
      paths: [input.path],
      running: true
    },
    enforcement
  )
  requireAdmission(evidence)
  return evidence
}

export function shouldBlockLaunch(evidence: AdmissionEvidence): boolean {
  return evidence.enforcement === 'enforce' && !evidence.admitted
}

/** Shared W→E behavior: warn records the result, enforce refuses it. */
export function requireAdmission(evidence: AdmissionEvidence): void {
  if (shouldBlockLaunch(evidence)) {
    throw new AdmissionRefusedError(evidence)
  }
  if (evidence.enforcement === 'warn' && !evidence.admitted) {
    console.warn(`[admission] ${admissionRefusalMessage(evidence)}`)
  }
}
