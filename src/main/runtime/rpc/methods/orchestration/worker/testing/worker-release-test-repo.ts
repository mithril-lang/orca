import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function createWorkerReleaseTestRepo(): { repoPath: string; remove: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'orca-worker-release-'))
  const repoPath = join(root, 'repo')
  const remotePath = join(root, 'remote.git')
  execFileSync('git', ['init', '--bare', '--quiet', remotePath])
  execFileSync('git', ['init', '--quiet', repoPath])
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath })
  execFileSync('git', ['config', 'user.name', 'Preflight Test'], { cwd: repoPath })
  execFileSync('git', ['commit', '--allow-empty', '--quiet', '-m', 'base'], { cwd: repoPath })
  execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath })
  execFileSync('git', ['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], { cwd: repoPath })
  return { repoPath, remove: () => rmSync(root, { recursive: true, force: true }) }
}
