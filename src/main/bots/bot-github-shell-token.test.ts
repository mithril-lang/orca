import { describe, expect, it } from 'vitest'
import { repositoryForBot } from './bot-github-shell-token'

const state = {
  installations: [
    {
      installationId: '184871819',
      repositories: [{ fullName: 'mithril-lang/orca' }, { fullName: 'mithril-lang/mithril-fund' }]
    }
  ]
}

describe('GitHub shell-token repository boundary', () => {
  it('allows a repository inside the enabled bot installation', () => {
    expect(repositoryForBot({ github: {}, name: 'orca-0' }, state, 'mithril-lang/orca')).toBe(
      '184871819'
    )
  })

  it('refuses a bot with GitHub off and a non-enumerated repository', () => {
    expect(() =>
      repositoryForBot({ github: null, name: 'orca-0' }, state, 'mithril-lang/orca')
    ).toThrow('GitHub is off')
    expect(() =>
      repositoryForBot({ github: {}, name: 'orca-0' }, state, 'mithril-lang/private-other')
    ).toThrow('does not include')
  })

  it('honors a removed installation even when the cloud still lists it', () => {
    expect(() =>
      repositoryForBot(
        { github: { removedInstallationIds: ['184871819'] }, name: 'orca-0' },
        state,
        'mithril-lang/orca'
      )
    ).toThrow('does not include')
  })

  it('matches repository names case-insensitively without widening scope', () => {
    expect(repositoryForBot({ github: {}, name: 'orca-0' }, state, 'Mithril-Lang/Orca')).toBe(
      '184871819'
    )
  })
})
