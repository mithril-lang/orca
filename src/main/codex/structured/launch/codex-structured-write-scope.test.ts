import { describe, expect, it } from 'vitest'
import { codexWriteScopeThreadConfig } from './codex-structured-launch-resolution'

describe('codexWriteScopeThreadConfig', () => {
  it('keeps the base thread config and closes Codex implicit temp roots', () => {
    expect(
      codexWriteScopeThreadConfig({ 'mcp_servers.docs.command': 'docs-mcp' }, [
        '/work/a',
        '/private/tmp/bot'
      ])
    ).toEqual({
      'mcp_servers.docs.command': 'docs-mcp',
      'sandbox_workspace_write.writable_roots': ['/work/a', '/private/tmp/bot'],
      'sandbox_workspace_write.exclude_slash_tmp': true,
      'sandbox_workspace_write.exclude_tmpdir_env_var': true
    })
  })

  it('copies the roots so later caller mutation cannot widen the opened thread', () => {
    const roots = ['/work/a']
    const config = codexWriteScopeThreadConfig(null, roots)
    roots.push('/outside')
    expect(config['sandbox_workspace_write.writable_roots']).toEqual(['/work/a'])
  })
})
