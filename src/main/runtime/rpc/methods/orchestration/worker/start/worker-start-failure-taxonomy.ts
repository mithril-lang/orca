import { classifyFailureFact } from './worker-start-failure-evidence'
import type { WorkerStartFailure } from './worker-start-failure-types'
export {
  WORKER_START_FAILURE_CLASSES,
  type WorkerStartFailure,
  type WorkerStartFailureClass,
  type WorkerStartFailureReason,
  type WorkerStartFailureRetry
} from './worker-start-failure-types'

/** Preserve the stage and structured cause; prose is only an evidence fallback for older hosts. */
export function classifyWorkerStartFailure(error: unknown, stage: string): WorkerStartFailure {
  const fact = classifyFailureFact(error, stage)
  return {
    ...fact,
    stage,
    effectsApplied: fact.class === 'post_launch_interrupted'
  }
}
