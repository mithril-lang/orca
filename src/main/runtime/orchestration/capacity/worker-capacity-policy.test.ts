import { describe, expect, it } from 'vitest'
import {
  assertWorkerCapacityAvailable,
  capacityClassFromStartOptions,
  workerCapacityPolicyFromEnv
} from './worker-capacity-policy'

describe('VKE worker capacity policy', () => {
  it('uses owner caps instead of larger-plan physical headroom', () => {
    expect(
      workerCapacityPolicyFromEnv({
        ORCA_WORKER_CAPACITY_POLICY: 'vke-v1',
        ORCA_VKE_PLAN: 'vc2-8c-32gb'
      })
    ).toEqual({ plan: 'vc2-8c-32gb', totalLimit: 6, classLimits: { normal: 5, build_test: 1 } })
  })

  it('keeps build/test disabled on the smaller plan', () => {
    expect(
      workerCapacityPolicyFromEnv({
        ORCA_WORKER_CAPACITY_POLICY: 'vke-v1',
        ORCA_VKE_PLAN: 'vc2-4c-8gb'
      })
    ).toEqual({ plan: 'vc2-4c-8gb', totalLimit: 5, classLimits: { normal: 5, build_test: 0 } })
  })

  it('rejects an incomplete or unsupported deployment policy', () => {
    expect(() =>
      workerCapacityPolicyFromEnv({ ORCA_WORKER_CAPACITY_POLICY: 'vke-v1' })
    ).toThrow('ORCA_VKE_PLAN must be set')
    expect(() =>
      workerCapacityPolicyFromEnv({
        ORCA_WORKER_CAPACITY_POLICY: 'vke-v1',
        ORCA_VKE_PLAN: 'unlisted-plan'
      })
    ).toThrow('unsupported VKE plan')
  })

  it('rejects the seventh worker and the second build/test worker', () => {
    const policy = workerCapacityPolicyFromEnv({
      ORCA_WORKER_CAPACITY_POLICY: 'vke-v1',
      ORCA_VKE_PLAN: 'vc2-6c-16gb'
    })!
    expect(() =>
      assertWorkerCapacityAvailable({
        policy,
        active: { normal: 5, build_test: 1 },
        capacityClass: 'normal'
      })
    ).toThrow('6/6 total')
    expect(() =>
      assertWorkerCapacityAvailable({
        policy,
        active: { normal: 2, build_test: 1 },
        capacityClass: 'build_test'
      })
    ).toThrow('1/1 build_test')
  })

  it('defaults legacy starts to normal and rejects an unknown class', () => {
    expect(capacityClassFromStartOptions({})).toBe('normal')
    expect(capacityClassFromStartOptions({ capacityClass: 'build_test' })).toBe('build_test')
    expect(() => capacityClassFromStartOptions({ capacityClass: 'deploy' })).toThrow(
      expect.objectContaining({ code: 'invalid_capacity_class' })
    )
  })
})
