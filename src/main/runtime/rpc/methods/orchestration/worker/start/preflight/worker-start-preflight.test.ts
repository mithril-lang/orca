import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitExecFileAsync } from '../../../../../../../git/command-runner/git-exec-file'
import type { Repo } from '../../../../../../../../shared/repository/repo-types'
import { preflightWorkerStart, WorkerStartPreflightError } from './worker-start-preflight'
import { WorkerStartParams } from '../../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await gitExecFileAsync(args, { cwd })).stdout.trim()
}

async function fixture(args: { configureRemote?: boolean; remoteUrl?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-worker-start-preflight-'))
  roots.push(root)
  const remotePath = join(root, 'remote.git')
  const repoPath = join(root, 'repo')
  await git(root, 'init', '--bare', '--quiet', remotePath)
  await git(root, 'init', '--quiet', repoPath)
  await git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'config', 'user.name', 'Preflight Test')
  await writeFile(join(repoPath, 'README.md'), 'base\n')
  await git(repoPath, 'add', 'README.md')
  await git(repoPath, 'commit', '--quiet', '-m', 'base')
  await git(repoPath, 'remote', 'add', 'origin', args.remoteUrl ?? remotePath)
  if (args.configureRemote !== false) {
    await git(repoPath, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main')
  }
  const repo: Repo = {
    id: 'repo',
    path: repoPath,
    displayName: 'Repo',
    badgeColor: '',
    addedAt: 0
  }
  const runtime = {
    showRepo: async () => repo,
    showTerminalWorkspaceLaunchScope: async () => ({
      id: `repo::${repoPath}`,
      path: repoPath,
      connectionId: null,
      repo,
      folderWorkspace: null
    })
  }
  return { root, repoPath, remotePath, repo, runtime }
}

describe('worker-start repo, remote and base-ref preflight', () => {
  it('passes a real repository, readable remote and base ref', async () => {
    const f = await fixture()

    await expect(
      preflightWorkerStart({
        runtime: f.runtime,
        from: 'term_coord',
        params: { repo: 'repo', worktree: 'new-top-level', baseBranch: 'main' }
      })
    ).resolves.toMatchObject({
      status: 'passed',
      workspacePath: f.repoPath,
      repoPath: f.repoPath,
      remote: 'origin',
      remoteUrl: f.remotePath,
      baseRef: 'main',
      remoteRef: 'refs/heads/main',
      remoteOid: expect.stringMatching(/^[0-9a-f]{40,64}$/)
    })
  })

  it('reports a missing workspace path before any worker starts', async () => {
    const f = await fixture()
    const missing = join(f.root, 'missing-workspace')
    const runtime = {
      ...f.runtime,
      showRepo: async () => ({ ...f.repo, path: missing })
    }

    await expect(
      preflightWorkerStart({
        runtime,
        from: 'term_coord',
        params: { repo: 'repo', worktree: 'new-top-level', baseBranch: 'main' }
      })
    ).rejects.toMatchObject({
      code: 'worker_start_preflight_failed',
      reason: 'workspace_path_missing',
      evidence: {
        status: 'failed',
        failureClass: 'preflight_refused',
        reason: 'workspace_path_missing',
        workspacePath: missing
      },
      data: {
        effectsApplied: false,
        preflight: {
          status: 'failed',
          failureClass: 'preflight_refused',
          reason: 'workspace_path_missing'
        },
        admission: null,
        capacity: null
      }
    })
  })

  it('reports a missing current workspace selected by path', async () => {
    const f = await fixture()
    const missing = join(f.root, 'missing-current')

    await expect(
      preflightWorkerStart({
        runtime: {
          ...f.runtime,
          showTerminalWorkspaceLaunchScope: async () => ({
            id: `folder:${missing}`,
            path: missing,
            connectionId: null,
            repo: null,
            folderWorkspace: null
          })
        },
        from: 'term_coord',
        params: WorkerStartParams.parse({
          spec: 'missing current',
          from: 'term_coord',
          worktree: `path:${missing}`
        })
      })
    ).rejects.toMatchObject({
      reason: 'workspace_path_missing',
      evidence: { workspacePath: missing }
    })
  })

  it('validates a resolved current workspace without requiring a worktree creation', async () => {
    const f = await fixture()

    await expect(
      preflightWorkerStart({
        runtime: f.runtime,
        coordinatorWorkspaceId: `repo::${f.repoPath}`,
        from: 'term_coord',
        params: WorkerStartParams.parse({
          spec: 'current',
          from: 'term_coord',
          worktree: 'current'
        })
      })
    ).resolves.toMatchObject({ status: 'passed', workspacePath: f.repoPath })
  })

  it('reports an unreadable configured remote URL', async () => {
    const f = await fixture({
      configureRemote: false,
      remoteUrl: join(tmpdir(), 'orca-preflight-no-such-remote.git')
    })

    const error = await preflightWorkerStart({
      runtime: f.runtime,
      from: 'term_coord',
      params: { repo: 'repo', worktree: 'new-top-level', baseBranch: 'main' }
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(WorkerStartPreflightError)
    expect(error).toMatchObject({
      reason: 'remote_unreadable',
      evidence: {
        remote: 'origin',
        remoteUrl: expect.stringContaining('orca-preflight-no-such-remote')
      }
    })
  })

  it('reports a repository with no configured remote', async () => {
    const f = await fixture({ configureRemote: false })
    await git(f.repoPath, 'remote', 'remove', 'origin')

    await expect(
      preflightWorkerStart({
        runtime: f.runtime,
        from: 'term_coord',
        params: { repo: 'repo', worktree: 'new-top-level', baseBranch: 'main' }
      })
    ).rejects.toMatchObject({ reason: 'remote_unreadable', evidence: { baseRef: 'main' } })
  })

  it('reports a configured remote whose URL is invalid', async () => {
    const f = await fixture({ configureRemote: false, remoteUrl: 'not a git remote' })

    await expect(
      preflightWorkerStart({
        runtime: f.runtime,
        from: 'term_coord',
        params: { repo: 'repo', worktree: 'new-top-level', baseBranch: 'main' }
      })
    ).rejects.toMatchObject({ reason: 'remote_unreadable', evidence: { remote: 'origin' } })
  })

  it('reports a base ref missing from the readable remote', async () => {
    const f = await fixture()

    await expect(
      preflightWorkerStart({
        runtime: f.runtime,
        from: 'term_coord',
        params: { repo: 'repo', worktree: 'new-top-level', baseBranch: 'missing-branch' }
      })
    ).rejects.toMatchObject({
      reason: 'base_ref_unresolved',
      evidence: {
        remote: 'origin',
        baseRef: 'missing-branch',
        remoteRef: 'refs/heads/missing-branch'
      }
    })
  })
})
