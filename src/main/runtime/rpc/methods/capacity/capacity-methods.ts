import type { z } from 'zod'
import { admit } from '../../../../../shared/capacity/capacity-admit'
import { defineMethod } from '../../core'
import { CapacityUpdate } from '../../../../../shared/rpc-contract/capacity/capacity-params'
import {
  isVkePlan,
  type CapacityAdmissionSettings,
  type CapacityRequest
} from '../../../../../shared/capacity/capacity-policy'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { capacityGateFor } from '../../../orchestration/capacity/runtime-capacity-gate'

const PROBES: Record<string, CapacityRequest> = {
  worker: { kind: 'worker', lane: 'normal', createsWorktree: false },
  worker_new_worktree: { kind: 'worker', lane: 'normal', createsWorktree: true },
  worker_build_test: { kind: 'worker', lane: 'build_test', createsWorktree: false },
  bot_turn: { kind: 'bot_turn' },
  worktree: { kind: 'worktree' }
}

export const CAPACITY_METHODS = [
  defineMethod({
    name: 'capacity.status',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => capacityStatus(runtime)
  }),
  defineMethod({
    name: 'capacity.update',
    permission: 'settings-write',
    params: CapacityUpdate,
    handler: async (params, { runtime }) => {
      const store = runtime.requireStore()
      if (!store.updateSettings) {
        throw new Error('runtime_unavailable')
      }
      const next = mergeCapacitySettings(store.getSettings().capacityAdmission, params)
      store.updateSettings({ capacityAdmission: next }, { notifyListeners: true })
      void capacityGateFor(runtime).drain()
      return capacityStatus(runtime)
    }
  })
]

async function capacityStatus(runtime: OrcaRuntimeService) {
  const gate = capacityGateFor(runtime)
  const policy = gate.policy()
  // A status read may wait for a fresh probe; requests never do.
  await gate.refresh(policy)
  const snapshot = gate.snapshot(policy)
  const decisions = Object.fromEntries(
    Object.entries(PROBES).map(([name, request]) => {
      const decision = admit(policy, snapshot, request)
      return [name, decision.decision === 'admit' ? 'admit' : `queue: ${decision.reason.message}`]
    })
  )
  return {
    policy,
    snapshot,
    decisions,
    queue: gate.queueView(),
    observed: gate.records.observations(),
    failed: gate.records.failures(),
    probeAgeMs: gate.probeAgeMs(policy),
    killSwitch: { env: 'ORCA_CAPACITY_ADMISSION', active: policy.modeSource === 'env' }
  }
}

function mergeCapacitySettings(
  current: CapacityAdmissionSettings | undefined,
  update: z.infer<typeof CapacityUpdate>
): CapacityAdmissionSettings {
  const base = update.reset ? {} : (current ?? {})
  const { reset: _reset, overrides, vkePlan, ...rest } = update
  return {
    ...base,
    ...rest,
    ...(vkePlan && isVkePlan(vkePlan) ? { vkePlan } : {}),
    ...(overrides || base.overrides
      ? {
          overrides: {
            ...base.overrides,
            ...overrides,
            ...(overrides?.maxWorkersByLane || base.overrides?.maxWorkersByLane
              ? {
                  maxWorkersByLane: {
                    ...base.overrides?.maxWorkersByLane,
                    ...overrides?.maxWorkersByLane
                  }
                }
              : {})
          }
        }
      : {})
  }
}
