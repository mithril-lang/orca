import { describe, expect, it } from 'vitest'
import { GitCommandTimeoutError } from '../../../../../../../shared/git/commands/git-command-timeout.ts'
import { agentSessionRefusalError } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals.ts'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error.ts'
import { classifyWorkerStartFailure } from './worker-start-failure-taxonomy'

const preflight = (
  reason: 'workspace_path_missing' | 'remote_unreadable' | 'base_ref_unresolved'
) =>
  new OrchestrationError('worker_start_preflight_failed', 'refused', {
    effectsApplied: false,
    preflight: { status: 'failed', reason },
    admission: null,
    capacity: null
  })

describe('classifyWorkerStartFailure', () => {
  it.each([
    ['workspace_path_missing', 'workspace_path_missing'],
    ['remote_unreadable', 'remote_unreadable'],
    ['base_ref_unresolved', 'base_ref_unresolved']
  ] as const)('classifies %s as a preflight refusal', (reason, expected) => {
    expect(classifyWorkerStartFailure(preflight(reason), 'terminal_create')).toEqual({
      class: 'preflight_refused',
      reason: expected,
      stage: 'terminal_create',
      effectsApplied: false,
      retryOwner: 'same-worker'
    })
  })

  it('keeps capacity defer separate from post-launch failure', () => {
    const error = new OrchestrationError('capacity_exhausted', 'memory is full', {
      effectsApplied: false,
      capacity: { limit: 'memory_headroom' }
    })
    expect(classifyWorkerStartFailure(error, 'agent_readiness')).toEqual({
      class: 'capacity_deferred',
      reason: 'capacity_limit',
      resource: 'memory',
      stage: 'agent_readiness',
      effectsApplied: false,
      retryOwner: 'organizer'
    })
  })

  it('preserves structured capacity evidence supplied by admission', () => {
    const error = new OrchestrationError('capacity_exhausted', 'disk is full', {
      effectsApplied: false,
      failure: {
        class: 'capacity_deferred',
        reason: 'capacity_limit',
        resource: 'disk',
        retryOwner: 'organizer'
      }
    })
    expect(classifyWorkerStartFailure(error, 'terminal_create')).toEqual({
      class: 'capacity_deferred',
      reason: 'capacity_limit',
      resource: 'disk',
      stage: 'terminal_create',
      effectsApplied: false,
      retryOwner: 'organizer'
    })
  })

  it.each([
    ['permission-denied', 'refuse'],
    ['policy-tier', 'refuse'],
    ['lease-unavailable', 'defer'],
    ['object-not-found', 'refuse']
  ] as const)('does not infer capacity from admission rule %s', (rule, decision) => {
    const error = new OrchestrationError('admission_refused', 'refused', {
      effectsApplied: false,
      admission: {
        admitted: false,
        decision,
        enforcement: 'enforce',
        rule
      },
      preflight: { status: 'passed' }
    })
    expect(classifyWorkerStartFailure(error, 'terminal_create')).toMatchObject({
      class: 'unclassified',
      reason: 'unknown',
      retryOwner: null
    })
  })

  it('classifies the bounded worktree deadline we saw from git', () => {
    expect(
      classifyWorkerStartFailure(new GitCommandTimeoutError(180_000), 'worktree_create')
    ).toEqual({
      class: 'bootstrap_timeout',
      reason: 'worktree_timeout',
      timeoutMs: 180_000,
      stage: 'worktree_create',
      effectsApplied: false,
      retryOwner: 'organizer'
    })
  })

  it('classifies worktree setup killed by signal 9 as resource exhaustion', () => {
    expect(
      classifyWorkerStartFailure(new Error('Preparing worktree reset signal 9'), 'setup_start')
    ).toEqual({
      class: 'capacity_deferred',
      reason: 'worktree_setup_resource_exhausted',
      stage: 'setup_start',
      effectsApplied: false,
      retryOwner: 'organizer'
    })
  })

  it('normalizes legacy spawn git ENOENT during worktree creation as a missing path', () => {
    expect(
      classifyWorkerStartFailure(
        Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT', syscall: 'spawn git' }),
        'worktree_create'
      )
    ).toMatchObject({
      class: 'preflight_refused',
      reason: 'workspace_path_missing',
      retryOwner: 'same-worker'
    })
  })

  it('classifies a conversation held by another chat', () => {
    const error = agentSessionRefusalError('agent_session_conflict', {
      reason: 'conversationHeldElsewhere'
    })
    expect(classifyWorkerStartFailure(error, 'terminal_create')).toMatchObject({
      class: 'session_state_refused',
      reason: 'conversation_open_elsewhere',
      session: { code: 'agent_session_conflict', details: { reason: 'conversationHeldElsewhere' } },
      retryOwner: 'same-worker'
    })
  })

  it('classifies a missing launch folder before spawn', () => {
    const error = Object.assign(new Error('gone'), {
      name: 'AgentSessionPreSpawnError',
      reason: 'launchFolderMissing',
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'launchFolderMissing' }
      }
    })
    expect(classifyWorkerStartFailure(error, 'terminal_create')).toMatchObject({
      class: 'session_state_refused',
      reason: 'launch_folder_missing',
      retryOwner: 'same-worker'
    })
  })

  it('classifies a reused terminal held by another Dispatch', () => {
    expect(
      classifyWorkerStartFailure(
        new OrchestrationError('terminal_busy', 'busy', { effectsApplied: false }),
        'terminal_create'
      )
    ).toMatchObject({
      class: 'session_state_refused',
      reason: 'terminal_busy',
      retryOwner: 'same-worker'
    })
  })

  it('classifies an agent that could not start as post-launch interruption', () => {
    expect(classifyWorkerStartFailure(new Error('startFailed'), 'terminal_create')).toMatchObject({
      class: 'post_launch_interrupted',
      reason: 'start_failed',
      effectsApplied: true
    })
    expect(
      classifyWorkerStartFailure(new Error('Agent did not become ready'), 'agent_readiness')
    ).toMatchObject({
      class: 'post_launch_interrupted',
      reason: 'start_failed',
      effectsApplied: true
    })
  })

  it('classifies a restart before the terminal receipt as interruption', () => {
    expect(
      classifyWorkerStartFailure(
        new Error('The runtime restarted before worker-start reached a terminal receipt.'),
        'terminal_create'
      )
    ).toMatchObject({ class: 'post_launch_interrupted', reason: 'runtime_restarted' })
  })
})
