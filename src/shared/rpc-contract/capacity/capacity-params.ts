import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { CAPACITY_MODES, VKE_PLANS } from '../../capacity/capacity-policy'

const Limit = lazyZodSchema(() => z.number().int().min(0).nullable())
const Gb = lazyZodSchema(() => z.number().min(0).nullable())

export const CapacityUpdate = lazyZodSchema(() =>
  z
    .object({
      /** Drop every saved capacity setting and return to this host's defaults. */
      reset: z.boolean().optional(),
      mode: z.enum(CAPACITY_MODES).optional(),
      profile: z.enum(['auto', 'local-mac', 'vke', 'generic']).optional(),
      vkePlan: z.enum(VKE_PLANS).optional(),
      worktreeVolumePath: z.string().min(1).optional(),
      overrides: z
        .object({
          maxWorkers: Limit.optional(),
          maxWorkersByLane: z
            .object({ normal: Limit.optional(), build_test: Limit.optional() })
            .strict()
            .optional(),
          maxBotTurns: Limit.optional(),
          maxLiveSessions: Limit.optional(),
          maxLiveWorktrees: Limit.optional(),
          idleSessionMinutes: Limit.optional(),
          minInternalFreeGb: Gb.optional(),
          minWorktreeVolumeFreePct: z.number().min(0).max(100).nullable().optional(),
          maxSwapUsedGb: Gb.optional(),
          minMemoryHeadroomGb: Gb.optional(),
          minBuildTestMemoryHeadroomGb: Gb.optional()
        })
        .strict()
        .optional()
    })
    .strict()
)
