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
import { HostProbeCache, type ProbeCacheTiming } from './host-probe-cache'
import { ProbeFlights, probeHostMetrics, probeKey } from './host-probe'
import { CapacityGateRecords } from './capacity-gate-records'
import type {
  CapacityGateHost,
  CapacityQueueEntryView,
  CapacityQueuedReceipt,
  QueuedEntry as Entry,
  QueuedKind,
  QueueKey,
  QueuedRequest
} from './capacity-gate-contract'
import { QUEUE_KEYS, queueKey, queuedReceipt } from './capacity-gate-contract'

// Releases drain at once; this retry only catches disk, swap or session changes with no signal.
const RETRY_MIN_MS = 10_000
const RETRY_MAX_MS = 120_000
const PROBE_TIMEOUT_MS = 10_000

/**
 * Per-host admission: counts come from the host, resources from the OS, and decisions from the
 * pure admit(). Slow host probes are cached and refreshed in the background, so no request
 * ever waits for one. Denied work waits in an in-memory FIFO per lane and starts when capacity frees;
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
  /** Observe-mode would-be denials and queued starts that failed, for `orca capacity status`. */
  readonly records = new CapacityGateRecords()
  private timer: ReturnType<typeof setTimeout> | null = null
  private retryMs = RETRY_MIN_MS
  private draining = false
  private drainAgain = false
  private readonly probes: HostProbeCache
  /** One in-flight call per metric source. */
  readonly flights: ProbeFlights

  constructor(
    private readonly host: CapacityGateHost,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly env: NodeJS.ProcessEnv = process.env,
    options: { timing?: ProbeCacheTiming; probeTimeoutMs?: number } = {}
  ) {
    const flights = new ProbeFlights(options.probeTimeoutMs ?? PROBE_TIMEOUT_MS)
    this.flights = flights
    this.probes = new HostProbeCache(
      (key) => probeHostMetrics({ host, platform, key, flights }),
      () => this.afterProbe(),
      options.timing
    )
  }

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

  /** Live counts plus the cached probe result; missing or stale probes read as unknown. */
  snapshot(policy = this.policy()): HostSnapshot {
    // Off means no probing at all, not even to show a status.
    const probed = policy.mode === 'off' ? {} : (this.probes.read(probeKey(policy)) ?? {})
    const workers = safely(() => this.host.activeWorkers())
    const botTurns = safely(() => this.host.activeBotTurns())
    const reservedWorkers = this.reserved.worker
    const reservedTurns = this.reserved.bot_turn.normal
    return {
      ...probed,
      ...(workers
        ? {
            activeWorkers: {
              normal: workers.normal + reservedWorkers.normal,
              build_test: workers.build_test + reservedWorkers.build_test
            }
          }
        : {}),
      ...(botTurns === undefined ? {} : { activeBotTurns: botTurns + reservedTurns })
    }
  }

  /** Re-probes the host now; bounded by the per-probe timeouts. */
  refresh(policy = this.policy()): Promise<void> {
    return policy.mode === 'off' ? Promise.resolve() : this.probes.refresh(probeKey(policy))
  }

  probeAgeMs(policy = this.policy()): number | null {
    return this.probes.ageMs(probeKey(policy))
  }

  /** Never awaits a probe. In observe mode a would-be queue is admitted and recorded instead. */
  async check(request: CapacityRequest, label: string = request.kind): Promise<CapacityDecision> {
    const policy = this.policy()
    if (policy.mode === 'off') {
      return { decision: 'admit', warnings: [] }
    }
    const decision = admit(policy, this.snapshot(policy), request)
    for (const warning of decision.warnings) {
      console.warn(`[capacity] ${warning}`)
    }
    if (decision.decision === 'admit' || policy.mode === 'enforce') {
      return decision
    }
    this.records.observe(request.kind, label, decision.reason)
    return { decision: 'admit', warnings: decision.warnings, observed: decision.reason }
  }

  /**
   * Starts now when capacity allows; otherwise queues `start` and returns a receipt the caller
   * shows instead of failing. Earlier waiters of the same kind always go first.
   */
  async admitOrQueue<T>(input: {
    request: QueuedRequest
    label: string
    /**
     * `queued` is true when this runs later from the queue, after the caller got its receipt.
     * Call `counted` once the host counts the work itself (its Dispatch row exists), so the
     * gate's reservation stops counting it a second time.
     */
    start: (queued: boolean, counted: () => void) => Promise<T>
    /** False refuses instead of queueing, for callers that cannot take a queued receipt. */
    queueWhenFull?: boolean
  }): Promise<{ started: T } | { queued: CapacityQueuedReceipt } | { refused: CapacityReason }> {
    const decision = await this.decide(input.request, input.label)
    if (decision.decision === 'admit') {
      return {
        started: await this.runReserved(input.request, (counted) => input.start(false, counted))
      }
    }
    if (input.queueWhenFull === false) {
      return { refused: decision.reason }
    }
    const entry = this.enqueue(input.request, input.label, decision.reason, () => {
      void this.runReserved(input.request, (counted) => input.start(true, counted)).catch(
        (error: unknown) => this.records.fail(entry, error)
      )
    })
    return {
      queued: queuedReceipt(entry, this.queues[queueKey(entry.request)].indexOf(entry) + 1)
    }
  }

  /** Waits (FIFO) until a slot is free; the returned release frees the reservation. */
  async waitForSlot(request: QueuedRequest, label: string): Promise<() => void> {
    const decision = await this.decide(request, label)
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
      // A release mid-drain may free a lane this pass already looked at.
      this.drainAgain = true
      return
    }
    this.draining = true
    let admitted = false
    try {
      do {
        this.drainAgain = false
        admitted = (await this.drainOnce()) || admitted
      } while (this.drainAgain)
    } finally {
      this.draining = false
      this.retryMs = admitted ? RETRY_MIN_MS : Math.min(this.retryMs * 2, RETRY_MAX_MS)
      this.syncTimer()
    }
  }

  private async drainOnce(): Promise<boolean> {
    let admitted = false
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
        // Starting reserves a slot synchronously; the next head sees it.
        head.start()
        admitted = true
      }
    }
    return admitted
  }

  dispose(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }

  /** Earlier waiters in this lane go first; the reason names this request's own limit if any. */
  private async decide(request: QueuedRequest, label: string): Promise<CapacityDecision> {
    const key = queueKey(request)
    if (this.queues[key].length > 0 && this.policy().mode === 'enforce') {
      await this.drain()
    }
    const own = await this.check(request, label)
    const head = this.policy().mode === 'enforce' ? this.queues[key][0] : undefined
    if (!head) {
      return own
    }
    return {
      decision: 'queue',
      reason: own.decision === 'queue' ? own.reason : head.reason,
      warnings: []
    }
  }

  private afterProbe(): void {
    if (QUEUE_KEYS.some((key) => this.queues[key].length > 0)) {
      void this.drain()
    }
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

  private async runReserved<T>(
    request: Entry['request'],
    start: (counted: () => void) => Promise<T>
  ): Promise<T> {
    const release = this.reserve(request)
    try {
      return await start(release)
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
      // A start or finish changes sessions and worktrees; re-probe in the background.
      void this.refresh()
      void this.drain()
    }
  }

  private syncTimer(): void {
    const waiting = QUEUE_KEYS.some((key) => this.queues[key].length > 0)
    if (waiting && !this.timer) {
      // Re-probing drains when it lands (afterProbe).
      this.timer = setTimeout(() => {
        this.timer = null
        void this.refresh()
      }, this.retryMs)
      this.timer.unref?.()
    } else if (!waiting && this.timer) {
      this.dispose()
    }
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
