import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { Repo } from '../../../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../../../shared/repository/repo-kind'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { getProjectRuntimeReadGitOptions } from '../../../../../../../workspaces/execution-host/project-runtime-git-options'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  assertWorkerPreflightDirectory,
  preflightRemoteBase
} from './worker-start-remote-preflight'
import { resolveDispatchCallerWorktreeId } from '../../../orchestration-caller-workspace'
import type { OrchestrationEntryCaller } from '../../../../../../orchestration/addressing/orchestration-caller-identity'

type PreflightRuntime = Pick<OrcaRuntimeService, 'showRepo' | 'showTerminalWorkspaceLaunchScope'> &
  Partial<
    Pick<OrcaRuntimeService, 'requireStore' | 'showTerminal' | 'getOrchestrationDispatchAuthority'>
  >

const emptyRemoteEvidence = {
  remote: null,
  remoteUrl: null,
  baseRef: null,
  remoteRef: null,
  remoteOid: null
} as const

export type WorkerStartPreflightEvidence = {
  status: 'passed' | 'failed'
  failureClass?: 'preflight_refused'
  reason?: 'workspace_path_missing' | 'remote_unreadable' | 'base_ref_unresolved'
  paths: string[]
  workspacePath: string | null
  repoPath: string | null
  remote: string | null
  remoteUrl: string | null
  baseRef: string | null
  remoteRef: string | null
  remoteOid: string | null
}

export type FailedWorkerStartPreflightEvidence = WorkerStartPreflightEvidence & { status: 'failed' }

export class WorkerStartPreflightError extends OrchestrationError {
  constructor(
    readonly evidence: FailedWorkerStartPreflightEvidence,
    readonly reason: 'workspace_path_missing' | 'remote_unreadable' | 'base_ref_unresolved',
    message: string
  ) {
    super('worker_start_preflight_failed', message, {
      effectsApplied: false,
      preflight: evidence,
      admission: null,
      capacity: null
    })
  }
}

/** Prove the workspace, remote URL and requested remote ref before admission can queue the start. */
export async function preflightWorkerStart(args: {
  runtime: PreflightRuntime
  coordinatorWorkspaceId?: string
  caller?: OrchestrationEntryCaller
  from: string
  params: Pick<z.infer<typeof WorkerStartParams>, 'worktree' | 'repo' | 'baseBranch' | 'terminal'>
}): Promise<WorkerStartPreflightEvidence> {
  if (args.params.terminal && !args.params.worktree) {
    return {
      status: 'passed',
      paths: [],
      workspacePath: null,
      repoPath: null,
      ...emptyRemoteEvidence
    }
  }
  let workspace: Awaited<ReturnType<typeof resolvePreflightWorkspace>>
  try {
    workspace = await resolvePreflightWorkspace(args)
  } catch (error) {
    throw new WorkerStartPreflightError(
      {
        status: 'failed',
        failureClass: 'preflight_refused',
        reason: 'workspace_path_missing',
        paths: [],
        workspacePath: null,
        repoPath: null,
        ...emptyRemoteEvidence
      },
      'workspace_path_missing',
      `worker-start could not resolve the requested workspace: ${error instanceof Error ? error.message : String(error)}. No effects were applied.`
    )
  }
  const workspacePath = workspace.path
  const repo = workspace.repo
  const repoPath = repo?.path ?? workspacePath
  let store: ReturnType<NonNullable<PreflightRuntime['requireStore']>> | undefined
  try {
    store = args.runtime.requireStore?.()
  } catch {}
  let gitOptions: { wslDistro?: string } = {}
  if (repo && store) {
    try {
      gitOptions = getProjectRuntimeReadGitOptions(store, repo)
    } catch (error) {
      throw new WorkerStartPreflightError(
        {
          status: 'failed',
          failureClass: 'preflight_refused',
          reason: 'remote_unreadable',
          paths: [workspacePath, repoPath],
          workspacePath,
          repoPath,
          ...emptyRemoteEvidence
        },
        'remote_unreadable',
        `worker-start could not resolve the Git runtime for ${repoPath}: ${error instanceof Error ? error.message : String(error)}. No effects were applied.`
      )
    }
  }
  const paths = [...new Set([workspacePath, repoPath])]
  await assertWorkerPreflightDirectory(workspacePath, paths)
  if (!repo || isFolderRepo(repo) || !createsWorktree(args.params.worktree)) {
    return {
      status: 'passed',
      paths,
      workspacePath,
      repoPath,
      remote: null,
      remoteUrl: null,
      baseRef: null,
      remoteRef: null,
      remoteOid: null
    }
  }
  if (repoPath !== workspacePath) {
    await assertWorkerPreflightDirectory(repoPath, paths)
  }
  return preflightRemoteBase({
    repoPath,
    paths,
    baseBranch: args.params.baseBranch,
    gitOptions
  })
}

async function resolvePreflightWorkspace(args: {
  runtime: PreflightRuntime
  coordinatorWorkspaceId?: string
  caller?: OrchestrationEntryCaller
  from: string
  params: Pick<z.infer<typeof WorkerStartParams>, 'worktree' | 'repo'>
}): Promise<{ path: string; repo: Repo | null }> {
  if (args.params.repo && args.params.worktree !== 'new-child') {
    const repo = await args.runtime.showRepo(args.params.repo)
    return { path: repo.path, repo }
  }
  const worktree = args.params.worktree
  const currentWorkspace = async () => {
    const worktreeId = await resolveDispatchCallerWorktreeId(
      {
        showTerminal:
          args.runtime.showTerminal ??
          (async () => {
            throw new Error('showTerminal unavailable')
          }),
        getOrchestrationDispatchAuthority:
          args.runtime.getOrchestrationDispatchAuthority?.bind(args.runtime) ?? (() => null)
      },
      args.from,
      args.caller
    )
    return `id:${worktreeId}`
  }
  if (createsWorktree(worktree)) {
    const selector = args.coordinatorWorkspaceId
      ? `id:${args.coordinatorWorkspaceId}`
      : await currentWorkspace()
    const scope = await args.runtime.showTerminalWorkspaceLaunchScope(selector)
    return { path: scope.path, repo: scope.repo }
  }
  const selector =
    worktree === 'current' || worktree === undefined
      ? args.coordinatorWorkspaceId
        ? `id:${args.coordinatorWorkspaceId}`
        : await currentWorkspace()
      : worktree
  const scope = await args.runtime.showTerminalWorkspaceLaunchScope(selector)
  return { path: scope.path, repo: scope.repo }
}

function createsWorktree(worktree: string | undefined): boolean {
  return worktree === 'new-child' || worktree === 'new-top-level'
}
