import { stat } from 'node:fs/promises'
import { redactString } from '../../../../../../../../shared/observability/redactor'
import { gitExecFileAsync } from '../../../../../../../git/command-runner/git-exec-file'
import { getDefaultBaseRefAsync } from '../../../../../../../git/refs/resolution/repo-default-base-ref'
import { snapshotRemoteNames } from '../../../../../../../git/refs/snapshot/branch-ref-snapshot'
import { getDefaultRemote } from '../../../../../../../git/remotes/repo-remote-queries'
import {
  WorkerStartPreflightError,
  type FailedWorkerStartPreflightEvidence,
  type WorkerStartPreflightEvidence
} from './worker-start-preflight'

const REMOTE_PROBE_TIMEOUT_MS = 15_000

export async function preflightRemoteBase(args: {
  repoPath: string
  paths: string[]
  baseBranch: string | undefined
  gitOptions: { wslDistro?: string }
}): Promise<WorkerStartPreflightEvidence> {
  let baseRef: string | null
  try {
    baseRef = args.baseBranch ?? (await getDefaultBaseRefAsync(args.repoPath, args.gitOptions))
  } catch {
    throw new WorkerStartPreflightError(
      failedEvidence(args.paths, args.repoPath, emptyRemoteEvidence, 'base_ref_unresolved'),
      'base_ref_unresolved',
      'worker-start could not resolve a base ref for this repository. Pass --base-branch and try again. No effects were applied.'
    )
  }
  if (!baseRef?.trim()) {
    throw new WorkerStartPreflightError(
      failedEvidence(args.paths, args.repoPath, emptyRemoteEvidence, 'base_ref_unresolved'),
      'base_ref_unresolved',
      'worker-start could not resolve a base ref for this repository. Pass --base-branch and try again. No effects were applied.'
    )
  }
  let remotes: string[]
  try {
    remotes = await snapshotRemoteNames(args.repoPath, args.gitOptions)
  } catch {
    throw new WorkerStartPreflightError(
      failedEvidence(args.paths, args.repoPath, emptyRemoteEvidence, 'remote_unreadable'),
      'remote_unreadable',
      `worker-start could not read the configured remotes for ${args.repoPath}. Repair the repository configuration and try again. No effects were applied.`
    )
  }
  const parsed = parseRemoteBase(baseRef, remotes)
  let remote: string
  try {
    remote = parsed?.remote ?? (await getDefaultRemote(args.repoPath, args.gitOptions, remotes))
  } catch {
    throw new WorkerStartPreflightError(
      failedEvidence(
        args.paths,
        args.repoPath,
        { ...emptyRemoteEvidence, baseRef },
        'remote_unreadable'
      ),
      'remote_unreadable',
      `worker-start could not choose a readable remote for ${args.repoPath}. Configure one remote or pass a qualified base ref. No effects were applied.`
    )
  }
  let remoteUrl: string | null = null
  try {
    remoteUrl = (
      await gitExecFileAsync(['remote', 'get-url', remote], {
        cwd: args.repoPath,
        ...args.gitOptions
      })
    ).stdout.trim()
  } catch {}
  if (!remoteUrl) {
    throw new WorkerStartPreflightError(
      failedEvidence(
        args.paths,
        args.repoPath,
        { ...emptyRemoteEvidence, remote, baseRef },
        'remote_unreadable'
      ),
      'remote_unreadable',
      `worker-start could not read remote "${remote}" for ${args.repoPath}. No effects were applied.`
    )
  }
  const shownRemoteUrl = displayRemoteUrl(remoteUrl)
  try {
    await gitExecFileAsync(['ls-remote', '--heads', remoteUrl, 'HEAD'], {
      cwd: args.repoPath,
      ...args.gitOptions,
      timeout: REMOTE_PROBE_TIMEOUT_MS,
      useConfiguredSshCommandForNetwork: true
    })
  } catch {
    throw new WorkerStartPreflightError(
      failedEvidence(
        args.paths,
        args.repoPath,
        {
          ...emptyRemoteEvidence,
          remote,
          remoteUrl: shownRemoteUrl,
          baseRef
        },
        'remote_unreadable'
      ),
      'remote_unreadable',
      `worker-start could not read remote "${remote}" at ${shownRemoteUrl}. Check the remote URL and credentials. No effects were applied.`
    )
  }
  const candidates = branchCandidates(parsed?.branch ?? normalizeBranchRef(baseRef))
  for (const remoteRef of candidates) {
    const remoteOid = await resolveRemoteRef(args.repoPath, remoteUrl, remoteRef, args.gitOptions)
    if (remoteOid) {
      return {
        status: 'passed',
        paths: args.paths,
        workspacePath: args.paths[0] ?? null,
        repoPath: args.repoPath,
        remote,
        remoteUrl: shownRemoteUrl,
        baseRef,
        remoteRef,
        remoteOid
      }
    }
  }
  throw new WorkerStartPreflightError(
    failedEvidence(
      args.paths,
      args.repoPath,
      {
        ...emptyRemoteEvidence,
        remote,
        remoteUrl: shownRemoteUrl,
        baseRef,
        remoteRef: candidates[0] ?? null
      },
      'base_ref_unresolved'
    ),
    'base_ref_unresolved',
    `worker-start could not resolve base ref "${baseRef}" on remote "${remote}". Check --base-branch and try again. No effects were applied.`
  )
}

export async function assertWorkerPreflightDirectory(path: string, paths: string[]): Promise<void> {
  try {
    if ((await stat(path)).isDirectory()) {
      return
    }
  } catch {}
  throw new WorkerStartPreflightError(
    {
      status: 'failed',
      failureClass: 'preflight_refused',
      reason: 'workspace_path_missing',
      paths,
      workspacePath: path,
      repoPath: path,
      ...emptyRemoteEvidence
    },
    'workspace_path_missing',
    `worker-start could not find the workspace directory ${path}. Repair the workspace path and try again. No effects were applied.`
  )
}

const emptyRemoteEvidence = {
  remote: null,
  remoteUrl: null,
  baseRef: null,
  remoteRef: null,
  remoteOid: null
} as const

function failedEvidence(
  paths: string[],
  repoPath: string,
  values: Pick<
    WorkerStartPreflightEvidence,
    'remote' | 'remoteUrl' | 'baseRef' | 'remoteRef' | 'remoteOid'
  >,
  reason: 'remote_unreadable' | 'base_ref_unresolved'
): FailedWorkerStartPreflightEvidence {
  return {
    status: 'failed',
    failureClass: 'preflight_refused',
    reason,
    paths,
    workspacePath: paths[0] ?? null,
    repoPath,
    ...values
  }
}

function parseRemoteBase(
  baseRef: string,
  remotes: readonly string[]
): { remote: string; branch: string } | null {
  const short = baseRef.startsWith('refs/remotes/')
    ? baseRef.slice('refs/remotes/'.length)
    : baseRef
  const remote = remotes
    .filter((candidate) => short.startsWith(`${candidate}/`))
    .sort((left, right) => right.length - left.length)[0]
  return remote ? { remote, branch: short.slice(remote.length + 1) } : null
}

function normalizeBranchRef(baseRef: string): string {
  return baseRef.startsWith('refs/heads/')
    ? baseRef.slice('refs/heads/'.length)
    : baseRef.startsWith('refs/tags/')
      ? baseRef.slice('refs/tags/'.length)
      : baseRef
}

function branchCandidates(branch: string): string[] {
  return branch.startsWith('refs/') ? [branch] : [`refs/heads/${branch}`, `refs/tags/${branch}`]
}

async function resolveRemoteRef(
  repoPath: string,
  remoteUrl: string,
  remoteRef: string,
  gitOptions: { wslDistro?: string }
): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['ls-remote', '--exit-code', remoteUrl, remoteRef], {
      cwd: repoPath,
      ...gitOptions,
      timeout: REMOTE_PROBE_TIMEOUT_MS,
      useConfiguredSshCommandForNetwork: true
    })
    return (
      stdout
        .split('\n')
        .find((line) => line.endsWith(`\t${remoteRef}`))
        ?.split('\t')[0] ?? null
    )
  } catch {
    return null
  }
}

function displayRemoteUrl(remoteUrl: string): string {
  const redacted = String(redactString(remoteUrl))
  try {
    const parsed = new URL(redacted)
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return redacted
  }
}
