import { registerFederationAnswerAtomicityTest } from './testing/federation-answer-atomicity.test-support'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import '../../../../orchestration/db/contract-constants'
import '../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../orchestration/db/dispatch-row-writer'
import '../../../../orchestration/db/attempt-outcome-projection'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/federation/environment-transport'
import { attachmentHostCapabilities } from './testing/federation-peer-capabilities.test-support'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { createFederationWorkerStartRequest as startRequest } from './testing/federation-request.test-support'
import {
  configureFederationWorkerRuntime,
  createFederationGitFixture
} from './testing/federation-runtime.test-support'
import { syncFederationBarrier } from './testing/federation-sync-barrier.test-support'

describe('orchestration federation', () => {
  const databases: OrchestrationDb[] = []
  let homeDb: OrchestrationDb
  let workerDb: OrchestrationDb
  let homeRuntime: OrcaRuntimeService
  let workerRuntime: OrcaRuntimeService
  let homeDispatcher: RpcDispatcher
  let workerDispatcher: RpcDispatcher
  let workerCapabilities: string[]
  let workerPeerFingerprint: string
  let gitFixture: Awaited<ReturnType<typeof createFederationGitFixture>>

  beforeEach(async () => {
    gitFixture = await createFederationGitFixture()
    homeDb = new OrchestrationDb(':memory:')
    workerDb = new OrchestrationDb(':memory:')
    databases.push(homeDb, workerDb)
    workerRuntime = new OrcaRuntimeService()
    workerRuntime.setOrchestrationDb(workerDb)
    workerDispatcher = new RpcDispatcher({
      runtime: workerRuntime,
      methods: ORCHESTRATION_METHODS
    })
    workerCapabilities = attachmentHostCapabilities(workerRuntime)
    workerPeerFingerprint = 'windows_peer_fingerprint'
    const transport: OrchestrationEnvironmentTransport = {
      resolve: () => {
        return {
          environmentId: 'environment_windows',
          name: 'windows',
          peerFingerprint: workerPeerFingerprint,
          pairingRevision: 73
        }
      },
      call: async (_selector, method, params, _timeoutMs, envelope) => {
        if (method === 'status.get') {
          return {
            id: 'status',
            ok: true,
            result: { ...workerRuntime.getStatus(), capabilities: workerCapabilities },
            _meta: { runtimeId: workerRuntime.getRuntimeId() }
          }
        }
        const response = await workerDispatcher.dispatch({
          id: `remote_${method}`,
          authToken: 'run-home-device-token',
          method,
          params,
          orchestrationContractVersion: envelope?.orchestrationContractVersion,
          orchestrationRequestId: envelope?.orchestrationRequestId
        })
        return response
      }
    }
    homeRuntime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    homeRuntime.setOrchestrationDb(homeDb)
    homeDispatcher = new RpcDispatcher({
      runtime: homeRuntime,
      methods: ORCHESTRATION_METHODS
    })
    vi.spyOn(homeRuntime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : null
    )
    configureFederationWorkerRuntime(workerRuntime, 'term_windows_worker', gitFixture.repoPath)
  })

  afterEach(async () => {
    homeRuntime.stopOrchestrationFederationRelay()
    for (const db of databases.splice(0)) {
      db.close()
    }
    await gitFixture.cleanup()
  })

  function createHomeTask() {
    const run = homeDb.createRun({
      objective: 'Mac to Windows',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    })
    return homeDb.createTask({ spec: 'Audit Windows behavior', runId: run.id })
  }

  it('resolves and preflights an exact remote worktree on the attachment host', async () => {
    const task = createHomeTask()
    const started = await homeDispatcher.dispatch(
      startRequest(task.id, {
        worktree: 'id:repo::windows-worktree',
        repo: undefined,
        name: undefined
      })
    )

    expect(started).toMatchObject({
      ok: true,
      result: {
        state: 'ready',
        worktreeId: 'repo::windows-worktree',
        preflight: {
          status: 'passed',
          workspacePath: gitFixture.repoPath
        }
      }
    })
    expect(workerRuntime.createManagedWorktree).not.toHaveBeenCalled()
  })

  it('preflights a remote new-top-level repo on the attachment host', async () => {
    const task = createHomeTask()
    const started = await homeDispatcher.dispatch(startRequest(task.id))

    expect(started).toMatchObject({
      ok: true,
      result: {
        state: 'ready',
        preflight: {
          status: 'passed',
          repoPath: gitFixture.repoPath,
          remoteRef: 'refs/heads/main'
        }
      }
    })
    expect(workerRuntime.createManagedWorktree).toHaveBeenCalledOnce()
  })

  it('durably relays remote completion into the home Run and acknowledges it', async () => {
    const task = createHomeTask()
    const started = await homeDispatcher.dispatch(startRequest(task.id))
    expect(started.ok).toBe(true)
    const dispatch = homeDb.getDispatchContext(task.id)!

    const sent = await workerDispatcher.dispatch({
      id: 'rpc_worker_done',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'worker_done_request',
      method: 'orchestration.send',
      params: {
        from: 'term_windows_worker',
        subject: 'Windows audit complete',
        body: 'Audited Windows behavior. Found no blocker. Nothing remains.',
        type: 'worker_done',
        payload: JSON.stringify({
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: 'succeeded',
          filesModified: []
        })
      }
    })
    expect(sent).toMatchObject({ ok: true, result: { lifecycle: { action: 'completed' } } })
    expect(homeDb.getTask(task.id)?.status).toBe('completed')

    await syncFederationBarrier(homeRuntime, homeDb)

    expect(homeDb.getTask(task.id)?.status).toBe('completed')
    expect(homeDb.getWorkerDispatch(dispatch.id)?.state).toBe('succeeded')
    expect(homeDb.getRunMailboxHistory(task.run_id, 10)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: expect.stringMatching(/^relay_/),
          type: 'worker_done',
          subject: 'Windows audit complete'
        })
      ])
    )
    expect(
      workerDb.listFederationRelay({
        dispatchId: dispatch.id,
        direction: 'to_home',
        afterSequence: 0
      })[0]
    ).toMatchObject({ acked_at: expect.any(String) })
  })

  registerFederationAnswerAtomicityTest(() => ({
    homeDb,
    workerDb,
    homeRuntime,
    homeDispatcher,
    createHomeTask
  }))
})
