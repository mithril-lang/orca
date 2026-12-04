import type { OrchestrationWorkerLaunchReceipt } from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import type { ReadyRemoteFederatedWorkerStartReceipt } from './federated-attach-receipt'

export function remoteReadyReceipt(
  remote: ReadyRemoteFederatedWorkerStartReceipt,
  stage: string,
  server: { environmentId: string; name: string },
  launch: OrchestrationWorkerLaunchReceipt,
  timeoutMs: number
) {
  return {
    state: 'ready' as const,
    stage,
    server,
    worktreeId: remote.worktreeId,
    terminalHandle: remote.terminalHandle,
    setup: remote.setup,
    launch,
    ...(remote.preflight ? { preflight: remote.preflight } : {}),
    timeoutMs,
    effects: remote.effects ?? [],
    residualResources: remote.residualResources ?? []
  }
}
