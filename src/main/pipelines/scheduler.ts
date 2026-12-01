export interface SchedulerDeps {
  now(): Date
  listActive(): Promise<{ id: string; intervalMs: number }[]>
  /** One tick of one pipeline. Errors are the caller's to record; the scheduler keeps going. */
  runTick(pipelineId: string): Promise<void>
  /** A check that could not run, for example while the database is down. The next check tries again. */
  onError?(error: unknown): void
}

export interface SchedulerOptions {
  checkEveryMs?: number
  /** After a wake from sleep, wait this long before ticking (same idea as Orca's wake settle). */
  wakeSettleMs?: number
}

/** Runs each active pipeline at its interval, one tick at a time per pipeline (spec section 4). */
export class Scheduler {
  private readonly lastRun = new Map<string, number>()
  private readonly running = new Set<string>()
  private settleUntil = 0
  private timer?: NodeJS.Timeout

  constructor(
    private readonly deps: SchedulerDeps,
    private readonly opts: SchedulerOptions = {}
  ) {}

  start(): void {
    this.stop()
    this.timer = setInterval(() => void this.check(), this.opts.checkEveryMs ?? 30_000)
    void this.check()
  }

  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }

  notifyWake(): void {
    this.settleUntil = this.deps.now().getTime() + (this.opts.wakeSettleMs ?? 120_000)
  }

  async check(): Promise<void> {
    const now = this.deps.now().getTime()
    if (now < this.settleUntil) return
    let active: { id: string; intervalMs: number }[]
    try {
      active = await this.deps.listActive()
    } catch (error) {
      this.deps.onError?.(error)
      return
    }
    for (const { id, intervalMs } of active) {
      const last = this.lastRun.get(id)
      if (last !== undefined && now - last < intervalMs) continue
      this.launch(id, now)
    }
  }

  async runNow(pipelineId: string): Promise<void> {
    this.launch(pipelineId, this.deps.now().getTime())
  }

  nextRunAt(pipelineId: string, intervalMs: number): string {
    const last = this.lastRun.get(pipelineId)
    const next = last === undefined ? this.deps.now().getTime() : last + intervalMs
    return new Date(Math.max(next, this.settleUntil)).toISOString()
  }

  isRunning(pipelineId: string): boolean {
    return this.running.has(pipelineId)
  }

  private launch(id: string, now: number): void {
    if (this.running.has(id)) return
    this.running.add(id)
    this.lastRun.set(id, now)
    void this.deps
      .runTick(id)
      .catch(() => undefined)
      .finally(() => this.running.delete(id))
  }
}
