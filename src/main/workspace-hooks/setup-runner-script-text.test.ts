import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPosixRunnerScript } from './setup-runner-script-text'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('buildPosixRunnerScript', () => {
  it.skipIf(process.platform === 'win32')(
    'fails before setup commands when the referenced toplevel is another worktree',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-setup-runner-'))
      roots.push(root)
      const otherRoot = join(root, 'other-worktree')
      mkdirSync(otherRoot)
      const marker = join(root, 'setup-ran')
      const fakeGit = join(root, 'git')
      writeFileSync(fakeGit, `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(otherRoot)}\n`)
      execFileSync('chmod', ['755', fakeGit])
      const runner = join(root, 'setup-runner.sh')
      writeFileSync(runner, buildPosixRunnerScript(`printf ran > ${JSON.stringify(marker)}`, root))

      const result = spawnSync('bash', [runner], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}` }
      })

      expect(result.status).toBe(1)
      expect(result.stderr).toContain('does not match worktree root')
      expect(() => readFileSync(marker, 'utf8')).toThrow()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'accepts a case-variant spelling of the same Git worktree root',
    () => {
      const root = mkdtempSync(join('/tmp', 'orca-setup-runner-'))
      roots.push(root)
      const canonicalRoot = realpathSync(root)
      const caseVariantRoot = canonicalRoot.replace(/^\/private\//, '/Private/')
      if (caseVariantRoot === canonicalRoot || !existsSync(caseVariantRoot)) {
        return
      }
      const fakeGit = join(root, 'git')
      writeFileSync(fakeGit, `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(canonicalRoot)}\n`)
      execFileSync('chmod', ['755', fakeGit])
      const runner = join(root, 'setup-runner.sh')
      writeFileSync(runner, buildPosixRunnerScript('# setup is valid', caseVariantRoot))

      const result = spawnSync('bash', [runner], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}` }
      })
      const exactStringComparison = spawnSync(
        'bash',
        ['-c', '[[ "$1" == "$2" ]]', 'bash', caseVariantRoot, canonicalRoot],
        { encoding: 'utf8' }
      )

      expect(result.status).toBe(0)
      expect(exactStringComparison.status).toBe(1)
    }
  )
})
