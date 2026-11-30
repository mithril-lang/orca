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
import { readHostResourceMetrics, type HostResourceMetrics } from './host-capacity-metrics'
import type {
  CapacityGateHost,
  CapacityQueueEntryView,
  CapacityQueuedReceipt,
  QueuedEntry as Entry,
  QueuedKind,
  QueuedRequest
} from './capacity-gate-contract'

// Releases drain at once; this retry only catches disk, swap or session changes with no signal.
const RETRY_MIN_MS = 10_000
const RETRY_MAX_MS = 120_000
const RESOURCE_TTL_MS = 5_000
const SCAN_TTL_MS = 30_000

/**
 * Per-host admission: counts come from the host, resources from the OS, and decisions from the
 * pure admit(). Denied work waits in an in-memory FIFO per kind and starts when capacity frees;
 * the queue does not survive an app restart.
 */
export class CapacityGate {
  private readonly queues: Record<QueuedKind, Entry[]> = { worker: [], bot_turn: [] }
  private readonly reserved: Record<QueuedKind, Record<CapacityLane, number>> = {
    worker: { normal: 0, build_test: 0 },
    bot_turn: { normal: 0, build_test: 0 }
  }
  private timer: ReturnType<typeof setTimeout> | null = null
  private retryMs = RETRY_MIN_MS
  private draining = false
  private resources: { at: number; key: string; value: Promise<HostResourceMetrics> } | null = null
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
      this.readResources(policy),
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

  async check(request: CapacityRequest): Promise<CapacityDecision> {
    const policy = this.policy()
    if (!policy.enabled) {
      return { decision: 'admit', warnings: [] }
    }
    const decision = admit(policy, await this.snapshot(policy), request)
    for (const warning of decision.warnings) {
      console.warn(`[capacity] ${warning}`)
    }
    return decision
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
    const decision =
      this.queues[kind].length > 0 && this.policy().enabled
        ? await this.headOfLineDecision(kind)
        : await this.check(input.request)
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
      this.queues[request.kind].length > 0 && this.policy().enabled
        ? await this.headOfLineDecision(request.kind)
        : await this.check(request)
    if (decision.decision === 'admit') {
      return this.reserve(request)
    }
    return new Promise((resolve) => {
      this.enqueue(request, label, decision.reason, () => resolve(this.reserve(request)))
    })
  }

  queueView(): CapacityQueueEntryView[] {
    return (['worker', 'bot_turn'] as const).flatMap((kind) =>
      this.queues[kind].map((entry, index) => ({
        id: entry.id,
        kind,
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
      for (const kind of ['worker', 'bot_turn'] as const) {
        for (;;) {
          const head = this.queues[kind][0]
          if (!head) {
            break
          }
          const decision = await this.check(head.request)
          if (decision.decision === 'queue') {
            head.reason = decision.reason
            break
          }
          this.queues[kind].shift()
          console.info(
            `[capacity] admitted queued ${kind} "${head.label}" after ${Math.round(
              (Date.now() - head.enqueuedAt) / 1000
            )}s`
          )
          head.start()
          admitted = true
          // Starting reserves a slot; the next head sees it.
          this.resources = null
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

  private async headOfLineDecision(kind: QueuedKind): Promise<CapacityDecision> {
    await this.drain()
    const head = this.queues[kind][0]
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
    this.queues[request.kind].push(entry)
    this.retryMs = RETRY_MIN_MS
    console.info(
      `[capacity] queued ${request.kind} "${label}" (${entry.id}) at position ${this.queues[request.kind].length}: ${reason.message}. In-memory only; an app restart drops it.`
    )
    this.syncTimer()
    return entry
  }

  private receipt(entry: Entry): CapacityQueuedReceipt {
    const position = this.queues[entry.request.kind].indexOf(entry) + 1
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
    const waiting = this.queues.worker.length + this.queues.bot_turn.length > 0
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

  private readResources(policy: CapacityPolicy): Promise<HostResourceMetrics> {
    const key = `${policy.worktreeVolumePath}|${policy.maxSwapUsedGb !== null || policy.minMemoryHeadroomGb !== null}`
    if (
      !this.resources ||
      this.resources.key !== key ||
      Date.now() - this.resources.at > RESOURCE_TTL_MS
    ) {
      this.resources = {
        at: Date.now(),
        key,
        value: readHostResourceMetrics({
          platform: this.platform,
          worktreeVolumePath: policy.worktreeVolumePath,
          readMemory: true
        })
      }
    }
    return this.resources.value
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
