import {
  isShebangLine,
  parseSetupScriptShebang,
  stripLeadingShebangLine
} from '../../shared/workspace-setup/setup-script-shebang'
import {
  quoteCmdDoubleQuoted,
  quotePosixShellUnlessPlainNoAt
} from '../../shared/shell/launch/shell-argument-quoting'

// Reject POSIX scripts before cmd can leave setup half-applied.
const WINDOWS_RUNNER_SHEBANG_REFUSAL = [
  'echo Orca setup: this script starts with a "#!" interpreter line, so it needs a POSIX shell. 1>&2',
  'echo Orca setup: this worktree runs setup through cmd.exe, which cannot execute it. 1>&2',
  'echo Orca setup: set the Windows terminal shell to Git Bash, or rewrite the script in cmd syntax. 1>&2',
  'exit /b 1',
  ''
].join('\r\n')

export function buildWindowsRunnerScript(
  script: string,
  worktreePath?: string,
  verifyGitRoot = true
): string {
  // Inherited delayed expansion would consume literal ! characters in user scripts.
  // Why: cmd expands percent pairs in a batch line before pushd receives the path.
  const rootGuard = worktreePath
    ? [
        `pushd ${quoteCmdDoubleQuoted(worktreePath.replaceAll('%', '%%'))}`,
        'if errorlevel 1 exit /b %errorlevel%',
        ...(verifyGitRoot
          ? [
              'for /f "delims=" %%G in (\'git rev-parse --show-toplevel\') do set "ORCA_SETUP_TOPLEVEL=%%G"',
              'if not defined ORCA_SETUP_TOPLEVEL exit /b 1',
              'pushd "%ORCA_SETUP_TOPLEVEL%"',
              'if errorlevel 1 exit /b %errorlevel%',
              'set "ORCA_SETUP_EXPECTED_ROOT=%CD%"',
              'popd',
              'if /I not "%ORCA_SETUP_EXPECTED_ROOT%"=="%CD%" (',
              '  echo Orca setup: git toplevel %ORCA_SETUP_EXPECTED_ROOT% does not match worktree root %CD%. 1>&2',
              '  exit /b 1',
              ')',
              // Keep the guard from leaking its comparison variable into another script line.
              'set "ORCA_SETUP_TOPLEVEL="',
              'set "ORCA_SETUP_EXPECTED_ROOT="'
            ]
          : [])
      ].join('\r\n')
    : ''
  const header = `@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n${rootGuard}${rootGuard ? '\r\n' : ''}`
  let runnerScript = header
  let isFirstLine = true

  for (const rawLine of iterateLfScriptLines(script)) {
    const command = rawLine.trim()
    if (isFirstLine) {
      isFirstLine = false
      if (isShebangLine(command)) {
        return `${header}${WINDOWS_RUNNER_SHEBANG_REFUSAL}`
      }
    }
    if (!command) {
      runnerScript += '\r\n'
      continue
    }

    // call returns from npm/pnpm batch shims; stop immediately on failure.
    runnerScript += `call ${command}\r\nif errorlevel 1 exit /b %errorlevel%\r\n`
  }

  return runnerScript
}

export function* iterateLfScriptLines(script: string): Generator<string> {
  let lineStart = 0

  for (let index = 0; index < script.length; index++) {
    if (script.charCodeAt(index) !== 10) {
      continue
    }
    const lineEnd = index > lineStart && script.charCodeAt(index - 1) === 13 ? index - 1 : index
    yield script.slice(lineStart, lineEnd)
    lineStart = index + 1
  }

  if (lineStart <= script.length) {
    yield script.slice(lineStart)
  }
}

export function buildPosixRunnerScript(
  script: string,
  worktreePath?: string,
  verifyGitRoot = true
): string {
  // bash <path> ignores shebang flags; replay them explicitly.
  const shebang = parseSetupScriptShebang(script)
  const declaredOptions = shebang?.shellOptions.length
    ? `set ${shebang.shellOptions.join(' ')}\n`
    : ''
  const body = shebang ? stripLeadingShebangLine(script) : script
  const rootCheck = worktreePath
    ? [
        `cd -- ${quotePosixShellUnlessPlainNoAt(worktreePath)}`,
        ...(verifyGitRoot
          ? [
              `expected_root=$(cd -P -- ${quotePosixShellUnlessPlainNoAt(worktreePath)} && pwd -P)`,
              'actual_root=$(git rev-parse --show-toplevel) || exit 1',
              'actual_root=$(cd -P -- "$actual_root" && pwd -P) || exit 1',
              'if [[ ! "$actual_root" -ef "$expected_root" ]]; then',
              '  printf \'Orca setup: git toplevel %s does not match worktree root %s.\\n\' "$actual_root" "$expected_root" >&2',
              '  exit 1',
              'fi'
            ]
          : [])
      ].join('\n')
    : ''
  return `#!/usr/bin/env bash\nset -e\n${declaredOptions}${rootCheck}${rootCheck ? '\n' : ''}${normalizeCrlfScriptLineEndings(body)}\n`
}

function normalizeCrlfScriptLineEndings(script: string): string {
  let crlfStart = script.indexOf('\r\n')
  if (crlfStart === -1) {
    return script
  }

  let normalized = script.slice(0, crlfStart)
  let chunkStart = crlfStart + 2
  normalized += '\n'
  crlfStart = script.indexOf('\r\n', chunkStart)

  while (crlfStart !== -1) {
    normalized += script.slice(chunkStart, crlfStart)
    normalized += '\n'
    chunkStart = crlfStart + 2
    crlfStart = script.indexOf('\r\n', chunkStart)
  }

  return `${normalized}${script.slice(chunkStart)}`
}
