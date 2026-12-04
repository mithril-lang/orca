import { vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { RuntimeTerminalShow } from '../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function createFederationGitFixture(): Promise<{
  root: string
  repoPath: string
  remotePath: string
  cleanup: () => Promise<void>
}> {
  const root = await fs.mkdtemp(join(tmpdir(), 'orca-federation-preflight-'))
  const remotePath = join(root, 'remote.git')
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '--bare', '--quiet', remotePath])
  execFileSync('git', ['init', '--quiet', repoPath])
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath })
  execFileSync('git', ['config', 'user.name', 'Federation Test'], { cwd: repoPath })
  execFileSync('git', ['commit', '--allow-empty', '--quiet', '-m', 'base'], { cwd: repoPath })
  execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath })
  execFileSync('git', ['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], { cwd: repoPath })
  return {
    root,
    repoPath,
    remotePath,
    cleanup: () => fs.rm(root, { recursive: true, force: true })
  }
}

export function configureFederationWorkerRuntime(
  runtime: OrcaRuntimeService,
  handle = 'term_windows_worker',
  repoPath = process.cwd()
): void {
  const terminal: RuntimeTerminalShow = {
    handle,
    ptyId: handle,
    worktreeId: 'repo::windows-worktree',
    worktreePath: repoPath,
    branch: 'remote-worker',
    tabId: 'tab_worker',
    leafId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    title: 'Codex',
    connected: true,
    writable: true,
    lastOutputAt: null,
    preview: '',
    paneRuntimeId: 1,
    rendererGraphEpoch: 1
  }
  vi.spyOn(runtime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
  vi.spyOn(runtime, 'showRepo').mockResolvedValue({
    id: 'windows-repo',
    kind: 'git',
    path: repoPath,
    displayName: 'Windows repo',
    badgeColor: 'blue',
    addedAt: 1
  })
  vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue({
    worktree: {
      id: terminal.worktreeId,
      repoId: 'repo',
      path: terminal.worktreePath,
      branch: terminal.branch,
      head: 'head',
      isBare: false,
      isMainWorktree: false,
      displayName: 'Remote worker',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    },
    startupTerminal: { spawned: true, handle },
    setupReceipt: {
      requested: 'run',
      hookFound: true,
      startupPolicy: 'start-immediately',
      state: 'running'
    }
  })
  vi.spyOn(runtime, 'listTerminals').mockResolvedValue({
    terminals: [
      terminal,
      {
        ...terminal,
        handle: 'term_windows_setup',
        ptyId: 'term_windows_setup',
        tabId: 'tab_setup',
        title: 'Setup'
      }
    ],
    totalCount: 2,
    truncated: false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preflight reads only the workspace id from this runtime fixture.
  vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValue({
    id: terminal.worktreeId
  } as never)
  vi.spyOn(runtime, 'showTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: terminal.worktreeId,
    path: repoPath,
    connectionId: null,
    repo: {
      id: 'windows-repo',
      kind: 'git',
      path: repoPath,
      displayName: 'Windows repo',
      badgeColor: 'blue',
      addedAt: 1
    },
    folderWorkspace: null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal creation reads only these stable fields in this fixture.
  vi.spyOn(runtime, 'createTerminal').mockResolvedValue({
    handle,
    worktreeId: terminal.worktreeId,
    title: 'Codex'
  } as never)
  vi.spyOn(runtime, 'waitForTerminal').mockResolvedValue({
    handle,
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  })
  vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(
    'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  )
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockReturnValue('windows_runtime:pty:1')
  vi.spyOn(runtime, 'getTerminalOrchestrationCliCommand').mockReturnValue('orca')
  vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
    handle,
    accepted: true,
    bytesWritten: 1
  })
  vi.spyOn(runtime, 'showTerminal').mockResolvedValue(terminal)
  vi.spyOn(runtime, 'getTerminalLivenessVerdict').mockReturnValue({
    status: 'live',
    ptyIds: [handle]
  })
  vi.spyOn(runtime, 'readTerminal').mockResolvedValue({
    handle,
    status: 'running',
    tail: ['remote output'],
    truncated: false,
    nextCursor: '1',
    limited: false
  })
  vi.spyOn(runtime, 'closeTerminal').mockResolvedValue({
    handle,
    tabId: 'tab-windows-worker',
    ptyKilled: true
  })
}
