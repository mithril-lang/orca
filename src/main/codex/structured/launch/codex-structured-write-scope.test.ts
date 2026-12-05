import { describe, expect, it } from 'vitest'
import {
  codexWriteScopeThreadConfig,
  codexWriteScopeThreadMode
} from './codex-structured-launch-resolution'

const scope = {
  mode: 'enforce' as const,
  roots: ['/work/a', '/private/tmp/bot'],
  hookCommand:
    "ELECTRON_RUN_AS_NODE=1 '/usr/bin/node' '/bot/scripts/write_control.mts' hook --agent codex --bot 'A Bot'"
}

describe('codexWriteScopeThreadConfig', () => {
  it('keeps the base thread config and closes Codex implicit temp roots', () => {
    expect(codexWriteScopeThreadConfig({ 'mcp_servers.docs.command': 'docs-mcp' }, scope)).toEqual({
      'mcp_servers.docs.command': 'docs-mcp',
      'features.hooks': true,
      'sandbox_workspace_write.writable_roots': ['/work/a', '/private/tmp/bot'],
      'sandbox_workspace_write.exclude_slash_tmp': true,
      'sandbox_workspace_write.exclude_tmpdir_env_var': true,
      'hooks.PreToolUse': [
        {
          matcher: '.*',
          hooks: [{ type: 'command', command: scope.hookCommand, timeout: 5 }]
        }
      ],
      'hooks.state': {
        '/<session-flags>/config.toml:pre_tool_use:0:0': {
          enabled: true,
          trusted_hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/)
        }
      }
    })
  })

  it('keeps Electron in Node mode in the per-thread write hook', () => {
    expect(scope.hookCommand).toMatch(/^ELECTRON_RUN_AS_NODE=1 /)
  })

  it('copies the roots so later caller mutation cannot widen the opened thread', () => {
    const roots = ['/work/a']
    const config = codexWriteScopeThreadConfig(null, { ...scope, roots })
    roots.push('/outside')
    expect(config['sandbox_workspace_write.writable_roots']).toEqual(['/work/a'])
  })

  it('forks a saved conversation so its new scoped policy takes effect', () => {
    expect(
      codexWriteScopeThreadMode('thread-saved', {
        mode: 'enforce',
        roots: ['/work/a'],
        hookCommand: scope.hookCommand
      })
    ).toEqual({ resumeThreadId: 'thread-saved', forkIfLoaded: true })
  })

  it('keeps an ordinary resume when the bot has no WriteScope', () => {
    expect(codexWriteScopeThreadMode('thread-saved', null)).toEqual({
      resumeThreadId: 'thread-saved',
      forkIfLoaded: false
    })
  })
})
