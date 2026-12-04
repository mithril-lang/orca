import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { vi } from 'vitest'

export function installWorkerReleaseWorkspaceFixture(
  runtime: OrcaRuntimeService,
  repoPath: string
): void {
  const repo = () => ({
    id: 'repo',
    path: repoPath,
    displayName: 'Repo',
    badgeColor: '',
    addedAt: 0
  })
  vi.spyOn(runtime, 'showRepo').mockImplementation(async () => repo())
  vi.spyOn(runtime, 'showTerminalWorkspaceLaunchScope').mockImplementation(async () => ({
    id: 'repo::worktree',
    path: repoPath,
    connectionId: null,
    repo: repo(),
    folderWorkspace: null
  }))
}
