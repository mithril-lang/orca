import { describe, expect, it } from 'vitest'
import { resolvePosixRunnerWorktreePath } from './setup-runner-command'

describe('resolvePosixRunnerWorktreePath', () => {
  it('uses the Linux spelling for a WSL UNC worktree', () => {
    expect(
      resolvePosixRunnerWorktreePath('\\\\wsl.localhost\\Ubuntu\\home\\me\\orca', {
        wslWorktree: true,
        nativeWindowsWorktree: false
      })
    ).toBe('/home/me/orca')
  })

  it('uses the Git Bash drive spelling for a native Windows worktree', () => {
    expect(
      resolvePosixRunnerWorktreePath('C:\\worktrees\\orca', {
        wslWorktree: false,
        nativeWindowsWorktree: true
      })
    ).toBe('/c/worktrees/orca')
  })
})
