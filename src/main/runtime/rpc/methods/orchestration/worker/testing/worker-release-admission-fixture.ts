import { vi } from 'vitest'

export function admittedWorkerReleaseTestRunner() {
  return vi.fn().mockResolvedValue({
    exitCode: 0,
    admitted: true,
    enforcement: 'enforce',
    decision: 'admit',
    rule: 'test-admit',
    stdoutTail: '',
    stderrTail: '',
    startedAt: 1,
    completedAt: 2,
    error: null
  })
}
