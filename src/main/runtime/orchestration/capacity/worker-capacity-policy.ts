import { OrchestrationError } from '../orchestration-error'
import type { WorkerCapacityClass } from '../db/orchestration-records'

export const VKE_CAPACITY_POLICY_ENV = 'ORCA_WORKER_CAPACITY_POLICY'
export const VKE_PLAN_ENV = 'ORCA_VKE_PLAN'

const SUPPORTED_VKE_PLANS = new Set([
  'vc2-4c-8gb',
  'vc2-6c-16gb',
  'vc2-8c-32gb',
  'vc2-16c-64gb',
  'vc2-24c-96gb',
  'vhp-12c-24gb-amd',
  'vhf-8c-32gb'
])

export type WorkerCapacityPolicy = {
  plan: string | null
  totalLimit: number
  classLimits: Record<WorkerCapacityClass, number>
}

export type ActiveWorkerCapacity = Record<WorkerCapacityClass, number>

export const DEFAULT_CAPACITY_CLASS: WorkerCapacityClass = 'normal'

/** The owner-approved execution cap, bounded by this deployment's physical plan. */
export function workerCapacityPolicyFromEnv(
  env: NodeJS.ProcessEnv = process.env
): WorkerCapacityPolicy | null {
  if (env[VKE_CAPACITY_POLICY_ENV] !== 'vke-v1') {
    return null
  }
  const plan = requiredValue(env, VKE_PLAN_ENV)
  if (!SUPPORTED_VKE_PLANS.has(plan)) {
    throw invalidPolicy(VKE_PLAN_ENV, `unsupported VKE plan ${plan}`)
  }
  if (plan === 'vc2-4c-8gb') {
    return { plan, totalLimit: 5, classLimits: { normal: 5, build_test: 0 } }
  }
  return { plan, totalLimit: 6, classLimits: { normal: 5, build_test: 1 } }
}

export function capacityClassFromStartOptions(startOptions: unknown): WorkerCapacityClass {
  if (!startOptions || typeof startOptions !== 'object' || Array.isArray(startOptions)) {
    return DEFAULT_CAPACITY_CLASS
  }
  const value = (startOptions as Record<string, unknown>).capacityClass
  if (value === undefined) {
    return DEFAULT_CAPACITY_CLASS
  }
  if (value === 'normal' || value === 'build_test') {
    return value
  }
  throw new OrchestrationError('invalid_capacity_class', 'Invalid worker capacity class.', {
    capacityClass: value
  })
}

export function assertWorkerCapacityAvailable(params: {
  policy: WorkerCapacityPolicy | null
  active: ActiveWorkerCapacity
  capacityClass: WorkerCapacityClass
}): void {
  const { policy, active, capacityClass } = params
  if (!policy) {
    return
  }
  const activeTotal = active.normal + active.build_test
  const classLimit = policy.classLimits[capacityClass]
  if (activeTotal >= policy.totalLimit || active[capacityClass] >= classLimit) {
    throw new OrchestrationError(
      'worker_capacity_exhausted',
      `Worker capacity is full for ${policy.plan}: ${activeTotal}/${policy.totalLimit} total, ` +
        `${active[capacityClass]}/${classLimit} ${capacityClass}.`,
      {
        plan: policy.plan,
        capacityClass,
        activeTotal,
        totalLimit: policy.totalLimit,
        activeClass: active[capacityClass],
        classLimit,
        effectsApplied: false
      }
    )
  }
}

function requiredValue(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim()
  if (!value) {
    throw invalidPolicy(key, `${key} must be set when ${VKE_CAPACITY_POLICY_ENV}=vke-v1`)
  }
  return value
}

function invalidPolicy(key: string, reason: string): Error {
  return new Error(`Invalid worker capacity policy ${key}: ${reason}`)
}
