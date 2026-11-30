import { randomUUID } from 'node:crypto'
import { admit } from '../../../../shared/capacity/capacity-admit'
import {
  resolveCapacityPolicy,
  type CapacityDecision,
  type CapacityLane,
  type CapacityPolicy,
  type CapacityReason,
  type CapacityRequest,
  type HostSnapshot
} from '../../../../shared/capacity/capacity-policy'
import { HostResourceMetricsCache } from './host-capacity-metrics'
import type {
  CapacityGateHost,
  CapacityObservation,
  CapacityQueueEntryView,
  CapacityQueuedReceipt,
  QueuedEntry as Entry,
  QueuedKind,
  QueueKey,
  QueuedRequest
} from './capacity-gate-contract'
import { QUEUE_KEYS, queueKey } from './capacity-gate-contract'

// Releases drain at once; this retry only catches disk, swap or session changes with no signal.
const RETRY_MIN_MS = 10_000
const OBSERVATION_LIMIT = 50
const RETRY_MAX_MS = 120_000
const SCAN_TTL_MS = 30_000

/**
 * Per-host admission: counts come from the host, resources from the OS, and decisions from the
 * pure admit(). Denied work waits in an in-memory FIFO per lane and starts when capacity frees;
 * the queue does not survive an app restart.
 */
export class CapacityGate {
  // One FIFO per lane, so a waiting build/test worker never holds up a normal one.
  private readonly queues: Record<QueueKey, Entry[]> = {
    'worker:normal': [],
    'worker:build_test': [],
    bot_turn: []
  }
  private readonly reserved: Record<QueuedKind, Record<CapacityLane, number>> = {
    worker: { normal: 0, build_test: 0 },
    bot_turn: { normal: 0, build_test: 0 }
  }
  private readonly observations: CapacityObservation[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private retryMs = RETRY_MIN_MS
  private draining = false
  private readonly resources = new HostResourceMetricsCache()
  private scans: {
    at: number
    value: Promise<{ sessions?: { live: number; idle: number }; worktrees?: number }>
  } | null = null

  constructor(
    private readonly host: CapacityGateHost,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly env: NodeJS.ProcessEnv = process.env
  ) {}

  policy(): CapacityPolicy {
    let settings: ReturnType<CapacityGateHost['settings']> = null
    try {
      settings = this.host.settings()
    } catch {
      settings = null
    }
    return resolveCapacityPolicy({
      settings: settings?.capacityAdmission,
      platform: this.platform,
      env: {
        ORCA_CAPACITY_ADMISSION: this.env.ORCA_CAPACITY_ADMISSION,
        ORCA_VKE_PLAN: this.env.ORCA_VKE_PLAN
      },
      defaultWorktreeVolumePath: settings?.workspaceDir ?? null
    })
  }

  async snapshot(policy = this.policy()): Promise<HostSnapshot> {
    const [resources, scans] = await Promise.all([
      this.resources.read(this.platform, policy.worktreeVolumePath),
      this.readScans(policy)
    ])
    const workers = safely(() => this.host.activeWorkers())
    const botTurns = safely(() => this.host.activeBotTurns())
    const reservedWorkers = this.reserved.worker
    const reservedTurns = this.reserved.bot_turn.normal
    return {
      ...resources,
      ...(workers
        ? {
            activeWorkers: {
              normal: workers.normal + reservedWorkers.normal,
              build_test: workers.build_test + reservedWorkers.build_test
            }
          }
        : {}),
      ...(botTurns === undefined ? {} : { activeBotTurns: botTurns + reservedTurns }),
      ...(scans.sessions
        ? { liveSessions: scans.sessions.live, idleSessions: scans.sessions.idle }
        : {}),
      ...(scans.worktrees === undefined ? {} : { liveWorktrees: scans.worktrees })
    }
  }

  /** In observe mode a would-be queue is admitted and recorded instead. */
  async check(request: CapacityRequest, label: string = request.kind): Promise<CapacityDecision> {
    const policy = this.policy()
    if (policy.mode === 'off') {
      return { decision: 'admit', warnings: [] }
    }
    const decision = admit(policy, await this.snapshot(policy), request)
    for (const warning of decision.warnings) {
      console.warn(`[capacity] ${warning}`)
    }
    if (decision.decision === 'admit' || policy.mode === 'enforce') {
      return decision
    }
    this.observations.unshift({
      at: Date.now(),
      kind: request.kind,
      label,
      reason: decision.reason
    })
    this.observations.length = Math.min(this.observations.length, OBSERVATION_LIMIT)
    console.info(
      `[capacity] observe: would queue ${request.kind} "${label}": ${decision.reason.message}; admitted (mode observe)`
    )
    return { decision: 'admit', warnings: decision.warnings, observed: decision.reason }
  }

  /** Newest first: what an enforcing gate would have queued or refused. */
  observationView(): CapacityObservation[] {
    return [...this.observations]
  }

  /**
   * Starts now when capacity allows; otherwise queues `start` and returns a receipt the caller
   * shows instead of failing. Earlier waiters of the same kind always go first.
   */
  async admitOrQueue<T>(input: {
    request: QueuedRequest
    label: string
    /** `queued` is true when this runs later from the queue, after the caller got its receipt. */
    start: (queued: boolean) => Promise<T>
    /** False refuses instead of queueing, for callers that cannot take a queued receipt. */
    queueWhenFull?: boolean
  }): Promise<{ started: T } | { queued: CapacityQueuedReceipt } | { refused: CapacityReason }> {
    const kind = input.request.kind
    const key = queueKey(input.request)
    const decision =
      this.queues[key].length > 0 && this.policy().mode === 'enforce'
        ? await this.headOfLineDecision(key)
        : await this.check(input.request, input.label)
    if (decision.decision === 'admit') {
      return { started: await this.runReserved(input.request, () => input.start(false)) }
    }
    if (input.queueWhenFull === false) {
      return { refused: decision.reason }
    }
    const entry = this.enqueue(input.request, input.label, decision.reason, () => {
      void this.runReserved(input.request, () => input.start(true)).catch((error: unknown) =>
        console.error(`[capacity] queued ${kind} "${input.label}" failed to start`, error)
      )
    })
    return { queued: this.receipt(entry) }
  }

  /** Waits (FIFO) until a slot is free; the returned release frees the reservation. */
  async waitForSlot(request: QueuedRequest, label: string): Promise<() => void> {
    const decision =
      this.queues[queueKey(request)].length > 0 && this.policy().mode === 'enforce'
        ? await this.headOfLineDecision(queueKey(request))
        : await this.check(request, label)
    if (decision.decision === 'admit') {
      return this.reserve(request)
    }
    return new Promise((resolve) => {
      this.enqueue(request, label, decision.reason, () => resolve(this.reserve(request)))
    })
  }

  queueView(): CapacityQueueEntryView[] {
    return QUEUE_KEYS.flatMap((key) =>
      this.queues[key].map((entry, index) => ({
        id: entry.id,
        kind: entry.request.kind,
        label: entry.label,
        enqueuedAt: entry.enqueuedAt,
        position: index + 1,
        reason: entry.reason
      }))
    )
  }

  /** Re-evaluates queue heads now; called on a timer and whenever a reservation is released. */
  async drain(): Promise<void> {
    if (this.draining) {
      return
    }
    this.draining = true
    let admitted = false
    try {
      for (const key of QUEUE_KEYS) {
        for (;;) {
          const head = this.queues[key][0]
          if (!head) {
            break
          }
          const decision = await this.check(head.request, head.label)
          if (decision.decision === 'queue') {
            head.reason = decision.reason
            break
          }
          this.queues[key].shift()
          console.info(
            `[capacity] admitted queued ${key} "${head.label}" after ${Math.round(
              (Date.now() - head.enqueuedAt) / 1000
            )}s`
          )
          head.start()
          admitted = true
          // Starting reserves a slot; the next head sees it.
          this.resources.invalidate()
        }
      }
    } finally {
      this.draining = false
      this.retryMs = admitted ? RETRY_MIN_MS : Math.min(this.retryMs * 2, RETRY_MAX_MS)
      this.syncTimer()
    }
  }

  dispose(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }

  private async headOfLineDecision(key: QueueKey): Promise<CapacityDecision> {
    await this.drain()
    const head = this.queues[key][0]
    return head
      ? { decision: 'queue', reason: head.reason, warnings: [] }
      : { decision: 'admit', warnings: [] }
  }

  private enqueue(
    request: Entry['request'],
    label: string,
    reason: CapacityReason,
    start: () => void
  ): Entry {
    const entry: Entry = {
      id: `cq_${randomUUID().slice(0, 12)}`,
      request,
      label,
      enqueuedAt: Date.now(),
      reason,
      start
    }
    this.queues[queueKey(request)].push(entry)
    this.retryMs = RETRY_MIN_MS
    console.info(
      `[capacity] queued ${request.kind} "${label}" (${entry.id}) at position ${this.queues[queueKey(request)].length}: ${reason.message}. In-memory only; an app restart drops it.`
    )
    this.syncTimer()
    return entry
  }

  private receipt(entry: Entry): CapacityQueuedReceipt {
    const position = this.queues[queueKey(entry.request)].indexOf(entry) + 1
    return {
      status: 'queued',
      queue: { id: entry.id, position, kind: entry.request.kind },
      reason: entry.reason,
      message: `queued: ${entry.reason.message}. It starts automatically when capacity frees (position ${position}); nothing was started yet.`
    }
  }

  private async runReserved<T>(request: Entry['request'], start: () => Promise<T>): Promise<T> {
    const release = this.reserve(request)
    try {
      return await start()
    } finally {
      release()
    }
  }

  private reserve(request: Entry['request']): () => void {
    const lane = request.kind === 'worker' ? request.lane : 'normal'
    this.reserved[request.kind][lane] += 1
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      this.reserved[request.kind][lane] -= 1
      this.scans = null
      void this.drain()
    }
  }

  private syncTimer(): void {
    const waiting = QUEUE_KEYS.some((key) => this.queues[key].length > 0)
    if (waiting && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null
        void this.drain()
      }, this.retryMs)
      this.timer.unref?.()
    } else if (!waiting && this.timer) {
      this.dispose()
    }
  }

  private readScans(policy: CapacityPolicy) {
    if (!this.scans || Date.now() - this.scans.at > SCAN_TTL_MS) {
      const value = Promise.all([
        this.host.sessions(policy.idleSessionMinutes).catch(() => undefined),
        this.host.liveWorktrees().catch(() => undefined)
      ]).then(([sessions, worktrees]) => ({ sessions, worktrees }))
      this.scans = { at: Date.now(), value }
    }
    return this.scans.value
  }
}

function safely<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    console.warn('[capacity] could not read a host count', error)
    return undefined
  }
}
