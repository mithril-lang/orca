import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readNearestVolume } from './host-capacity-metrics'

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('readNearestVolume', () => {
  it('measures a worktree root that does not exist yet on its nearest existing ancestor', async () => {
    root = mkdtempSync(path.join(tmpdir(), 'capacity-volume-'))

    const volume = await readNearestVolume(path.join(root, 'not', 'created', 'yet'))

    expect(volume?.freeGb).toBeGreaterThan(0)
    expect(volume?.freePct).toBeGreaterThan(0)
  })
})
