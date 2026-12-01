import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  appendWorkareaLedgerRow,
  readActiveWorkareaClaims,
  workareaClaimRow,
  workareaLedgerPath,
  workareaReleaseRow
} from './workarea-ledger'

let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'workarea-ledger-'))
  file = path.join(dir, 'nested', 'ledger.jsonl')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const links = { pr: null, linear: null, item: null, dispatch: null }

describe('workarea ledger', () => {
  it('defaults under ~/.orca and honours WORKAREA_LEDGER', () => {
    expect(workareaLedgerPath({}, '/home/me')).toBe(
      '/home/me/.orca/bots/shared/workarea/ledger.jsonl'
    )
    expect(workareaLedgerPath({ WORKAREA_LEDGER: '/tmp/l.jsonl' }, '/home/me')).toBe('/tmp/l.jsonl')
  })

  it('writes claim and release rows in the shared schema', () => {
    const now = new Date(Date.UTC(2026, 11, 1, 2, 0, 0))
    const claim = workareaClaimRow(
      {
        path: '/wt/a',
        bot: 'claude',
        host: 'local',
        purpose: 'Item 1372',
        links: {
          pr: 'https://github.com/o/r/pull/7',
          linear: 'ENG-1',
          item: 1372,
          dispatch: 'ctx_1'
        }
      },
      now
    )
    expect(claim).toMatchObject({
      event: 'claim',
      path: '/wt/a',
      kind: 'git-worktree',
      bot: 'claude',
      host: 'local',
      purpose: 'Item 1372',
      links: {
        pr: 'https://github.com/o/r/pull/7',
        linear: 'ENG-1',
        item: 1372,
        dispatch: 'ctx_1'
      },
      leaseExpiresAt: 1796090400 + 168 * 3600,
      source: 'orca'
    })
    expect(claim.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4}$/)
    expect(workareaReleaseRow('/wt/a', 'pr-merged', now)).toMatchObject({
      event: 'release',
      path: '/wt/a',
      reason: 'pr-merged',
      epoch: 1796090400,
      source: 'orca'
    })
  })

  it('only appends: earlier lines, including foreign ones, stay byte for byte', async () => {
    await appendWorkareaLedgerRow(file, workareaReleaseRow('/wt/x', 'worktree-removed'))
    const before = await readFile(file, 'utf8')
    const foreign = '{"event": "claim", "path": "/py", "kind": "agent-scratch"}\n'
    await writeFile(file, before + foreign)
    await appendWorkareaLedgerRow(file, workareaReleaseRow('/wt/y', 'pr-closed'))
    const after = await readFile(file, 'utf8')
    expect(after.startsWith(before + foreign)).toBe(true)
    expect(after.endsWith('\n')).toBe(true)
    expect(JSON.parse(after.trim().split('\n').at(-1)!)).toMatchObject({ path: '/wt/y' })
  })

  it('keeps every concurrent append a whole line', async () => {
    const purpose = 'x'.repeat(8_000)
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        appendWorkareaLedgerRow(
          file,
          workareaClaimRow({ path: `/wt/${index}`, bot: null, host: 'local', purpose, links })
        )
      )
    )
    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n')
    expect(lines).toHaveLength(40)
    const paths = lines.map((line) => JSON.parse(line).path).sort()
    expect(new Set(paths).size).toBe(40)
  })

  it('folds claims, releases and reclaims from any writer, skipping torn lines', async () => {
    await writeFile(
      file.replace('nested/', ''),
      [
        '{"event":"claim","path":"/a","links":{"pr":"https://github.com/o/r/pull/1"}}',
        '{"event":"claim","path":"/b","links":{"item":"990"}}',
        '{"event":"claim","path":"/c"}',
        '{"event":"release","path":"/a"}',
        '{"event":"reclaimed","path":"/c"}',
        '{"event":"claim","path":"/d"',
        '{"event":"renew","path":"/b","leaseExpiresAt":1}'
      ].join('\n')
    )
    expect(await readActiveWorkareaClaims(file.replace('nested/', ''))).toEqual([
      { path: '/b', links: { pr: null, linear: null, item: 990, dispatch: null } }
    ])
    expect(await readActiveWorkareaClaims(path.join(dir, 'missing.jsonl'))).toEqual([])
  })
})
