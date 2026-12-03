// Ontology admission (`mithril-oac`) for worker-start: the paths the worker will touch must be admitted
// before anything is placed.
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RpcContext } from '../../../../../core'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { WorkerStartParams } from '../../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { admissionEnforcement } from '../../../../../../../../shared/orchestration/admission/admission-evidence'
import {
  AdmissionRefusedError,
  mithrilOacAdmissionRunner,
  ORCA_ADMISSION_BOT,
  requireAdmission
} from '../../../../../../../orchestration/admission/mithril-oac-admission'

/** Throws `admission_refused` (no effects applied) when the ontology refuses this start. */
export async function admitWorkerStartOntology(
  ctx: Pick<RpcContext, 'runtime' | 'orchestrationCaller' | 'admissionRunner'>,
  params: z.infer<typeof WorkerStartParams>
): Promise<void> {
  const enforcement = admissionEnforcement()
  if (enforcement === 'off') {
    return
  }
  const caller = ctx.orchestrationCaller
  const coordinatorWorkspaceId = caller && 'workspaceId' in caller ? caller.workspaceId : undefined
  const paths = await resolveWorkerAdmissionPaths(ctx.runtime, coordinatorWorkspaceId, params)
  const runAdmission = ctx.admissionRunner ?? mithrilOacAdmissionRunner
  const admission = await runAdmission(
    {
      bot: ORCA_ADMISSION_BOT,
      actor: 'session',
      paths,
      spawnsWorkers: true,
      running: true,
      ...(caller?.orcaSessionId ? { actorSessionId: caller.orcaSessionId } : {})
    },
    enforcement
  )
  try {
    requireAdmission(admission)
  } catch (error) {
    if (!(error instanceof AdmissionRefusedError)) {
      throw error
    }
    throw new OrchestrationError('admission_refused', error.message, {
      effectsApplied: false,
      admission: error.evidence
    })
  }
}

async function resolveWorkerAdmissionPaths(
  runtime: OrcaRuntimeService,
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
