import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { admissionEnforcement } from '../../../../../../../../shared/orchestration/admission/admission-evidence'
import {
  AdmissionRefusedError,
  mithrilOacAdmissionRunner,
  ORCA_ADMISSION_BOT,
  requireAdmission,
  type AdmissionRunner
} from '../../../../../../../orchestration/admission/mithril-oac-admission'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { WorkerStartPreflightEvidence } from './worker-start-preflight'

type AdmissionRuntime = Pick<OrcaRuntimeService, 'showRepo' | 'showTerminalWorkspaceLaunchScope'>

export async function admitWorkerStartPreflight(args: {
  runtime: AdmissionRuntime
  params: z.infer<typeof WorkerStartParams>
  caller: { workspaceId?: string; orcaSessionId?: string } | null
  admissionRunner?: AdmissionRunner
  preflight: WorkerStartPreflightEvidence
}) {
  const paths = await resolveWorkerAdmissionPaths(
    args.runtime,
    args.caller?.workspaceId,
    args.params
  )
  const runAdmission = args.admissionRunner ?? mithrilOacAdmissionRunner
  const evidence = await runAdmission(
    {
      bot: ORCA_ADMISSION_BOT,
      actor: 'session',
      paths,
      spawnsWorkers: true,
      running: true,
      ...(args.caller?.orcaSessionId ? { actorSessionId: args.caller.orcaSessionId } : {})
    },
    admissionEnforcement()
  )
  try {
    requireAdmission(evidence)
    return evidence
  } catch (error) {
    if (!(error instanceof AdmissionRefusedError)) {
      throw error
    }
    throw new OrchestrationError('admission_refused', error.message, {
      effectsApplied: false,
      admission: error.evidence,
      preflight: args.preflight
    })
  }
}

async function resolveWorkerAdmissionPaths(
  runtime: AdmissionRuntime,
  coordinatorWorkspaceId: string | undefined,
  params: z.infer<typeof WorkerStartParams>
): Promise<string[]> {
  const worktree = params.worktree
  const selector =
    worktree === 'current' || worktree === undefined
      ? coordinatorWorkspaceId
        ? `id:${coordinatorWorkspaceId}`
        : undefined
      : worktree === 'new-child'
        ? coordinatorWorkspaceId
          ? `id:${coordinatorWorkspaceId}`
          : undefined
        : worktree.startsWith('path:')
          ? worktree
          : worktree.startsWith('id:')
            ? worktree
            : undefined
  if (selector?.startsWith('path:')) {
    return [selector.slice('path:'.length)]
  }
  if (selector) {
    return [(await runtime.showTerminalWorkspaceLaunchScope(selector)).path]
  }
  if (worktree === 'new-top-level' && params.repo) {
    return [(await runtime.showRepo(params.repo)).path]
  }
  if (!worktree && params.repo) {
    return [(await runtime.showRepo(params.repo)).path]
  }
  return []
}
