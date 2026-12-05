import { describe, expect, it } from 'vitest'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  admissionRefusalMessage,
  createMithrilOacAdmissionRunner,
  parseAdmissionOutput,
  shouldBlockLaunch
} from './mithril-oac-admission'

const request = {
  bot: 'Platform Engineering',
  actor: 'worker' as const,
  paths: ['/workspace'],
  spawnsWorkers: true
}

async function fixture(source: string) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-admission-'))
  const executable = join(dir, 'admission')
  await writeFile(executable, `#!/bin/sh\n${source}\n`)
  await chmod(executable, 0o755)
  return { dir, executable }
}

describe('Mithril ontology admission', () => {
  it('reads the pretty-printed admit verdict without treating earlier logs as the verdict', () => {
    expect(
      parseAdmissionOutput(
        'admission: checking\n{\n  "decision": "admit",\n  "rule": "capacity-ok"\n}\n'
      )
    ).toEqual({ decision: 'admit', rule: 'capacity-ok' })
  })

  it('admits only exit 0 with an admit verdict', async () => {
    const { dir, executable } = await fixture(
      `printf '%s\\n' '{"decision":"admit","rule":"capacity-ok"}'; exit 0`
    )
    try {
      const evidence = await createMithrilOacAdmissionRunner({ executable })(request, 'enforce')
      expect(evidence).toMatchObject({
        exitCode: 0,
        decision: 'admit',
        admitted: true,
        rule: 'capacity-ok'
      })
      expect(shouldBlockLaunch(evidence)).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('passes an explicit CLI entrypoint once when running it through Node', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-admission-cli-'))
    const cli = join(dir, 'admission-cli.mjs')
    await writeFile(
      cli,
      [
        'const args = process.argv.slice(2)',
        "process.stdout.write(JSON.stringify({ decision: args[0] === 'act' && args[1] === 'admit-precheck' ? 'admit' : 'refuse', rule: args.join(' ') }))"
      ].join('\n')
    )
    try {
      const evidence = await createMithrilOacAdmissionRunner({ cli })(request, 'enforce')
      expect(evidence).toMatchObject({
        admitted: true,
        decision: 'admit',
        rule: expect.stringMatching(/^act admit-precheck(?: |$)/)
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each([
    ['defer', 2, '{"decision":"defer","rule":"capacity-full"}'],
    ['refuse', 3, '{"decision":"refuse","rule":"storage-unmounted"}'],
    ['unavailable', 0, 'not json']
  ])('blocks %s under enforce', async (decision, exitCode, stdout) => {
    const { dir, executable } = await fixture(`printf '%s\\n' '${stdout}'; exit ${exitCode}`)
    try {
      const evidence = await createMithrilOacAdmissionRunner({ executable })(request, 'enforce')
      expect(evidence).toMatchObject({ decision, exitCode, admitted: false })
      expect(shouldBlockLaunch(evidence)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('records a failure but does not block under the emergency warn override', async () => {
    const { dir, executable } = await fixture('exit 2')
    try {
      const evidence = await createMithrilOacAdmissionRunner({ executable })(request, 'warn')
      expect(shouldBlockLaunch(evidence)).toBe(false)
      expect(admissionRefusalMessage(evidence)).toContain('exit 2')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('blocks a missing executable before any caller action', async () => {
    const evidence = await createMithrilOacAdmissionRunner({
      executable: '/definitely/missing/mithril-oac'
    })(request, 'enforce')
    expect(evidence).toMatchObject({ decision: 'unavailable', admitted: false, exitCode: null })
    expect(shouldBlockLaunch(evidence)).toBe(true)
  })

  it('never passes a non-zero exit that happens to print an admit verdict', async () => {
    const { dir, executable } = await fixture(`printf '%s\\n' '{"decision":"admit"}'; exit 3`)
    try {
      const evidence = await createMithrilOacAdmissionRunner({ executable })(request, 'enforce')
      expect(evidence).toMatchObject({ decision: 'admit', exitCode: 3, admitted: false })
      expect(shouldBlockLaunch(evidence)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
