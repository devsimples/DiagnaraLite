import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Catalog } from '@shared/catalog'
import type { PrecheckSnapshot, ReviewResult, ReviewSummary } from '@shared/reviews'
import type { RunStatus, RunSummary } from '@shared/runs'
import type { PipelineRepository } from '../pipelines/repo'
import { formatStamp, type RunEngine } from '../runs/engine'
import type { RunRepository } from '../runs/repo'
import type { SignatureStore } from '../signatures/store'
import { runPrecheck, type PrecheckApi } from './precheck'
import type { ReviewRepository } from './repo'
import { parseReviewResult } from './result'
import { dueAt, nextRunAt, reviewWindow } from './schedule'
import type { ReviewPipeline } from './schema'
import { buildReviewLaunch, type KnownFinding } from './session'

export interface ReviewerOptions {
  pipelines: PipelineRepository
  reviews: ReviewRepository
  signatures: SignatureStore
  runs: RunRepository
  engine: RunEngine
  /** Current catalog. Throws when catalog.yaml is invalid. */
  catalog: () => Catalog
  /** The provider API of a log source, for the pre-check. Never Claude (ADR 0011, D0). */
  precheckApi: (connection: string) => Promise<PrecheckApi>
  /** Link to the dashboard in the provider's web app, for the prompt and the report. */
  dashboardUrl?: (connection: string, dashboardId: string) => string | null
  appRoot: string
  /** Where each review's folder goes: `<reviewsDir>/<pipeline>/<date>`. */
  reviewsDir: string
  now?: () => Date
  checkEveryMs?: number
  /** Review sessions at the same time. Reviews are long; one at a time by default. */
  maxConcurrent?: number
}

/** Run statuses after which a review session will not produce a result unless the engineer resumes it. */
const ENDED_WITHOUT_RESULT: RunStatus[] = ['failed', 'cancelled', 'interrupted', 'needs_attention']

/**
 * Scheduled reviews (ADR 0011): the schedule, the pre-check, the Claude session and applying its result.
 * Emits `reviews-changed`, `signatures-changed`, `review-finished` (ReviewSummary) and `error-log`.
 */
export class Reviewer extends EventEmitter {
  private chain: Promise<void> = Promise.resolve()
  private timer?: NodeJS.Timeout
  private started = false
  /** Run endings already applied: the engine reports a completed run again when its process exits. */
  private readonly applied = new Set<string>()
  private readonly onRunUpdated = (run: RunSummary) => {
    if (run.kind === 'review') this.serial(() => this.runUpdated(run))
  }
  private readonly onProviderChanged = () => this.serial(() => this.drain())

  constructor(private readonly o: ReviewerOptions) {
    super()
  }

  private now(): Date {
    return this.o.now?.() ?? new Date()
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.o.engine.on('run-updated', this.onRunUpdated)
    this.o.engine.on('provider-changed', this.onProviderChanged)
    this.serial(() => this.reconcile())
    this.timer = setInterval(() => void this.check(), this.o.checkEveryMs ?? 60_000)
    this.timer.unref()
  }

  stop(): void {
    this.started = false
    clearInterval(this.timer)
    this.o.engine.off('run-updated', this.onRunUpdated)
    this.o.engine.off('provider-changed', this.onProviderChanged)
  }

  /** Resolves once queued work has been handled. */
  async settle(): Promise<void> {
    let current: Promise<void>
    do {
      current = this.chain
      await current
    } while (current !== this.chain)
  }

  /** Starts the reviews whose schedule passed since their last review or activation. */
  async check(): Promise<void> {
    const now = this.now()
    for (const p of await this.o.pipelines.listActiveReviews()) {
      const last = await this.o.reviews.lastStarted(p.id)
      const anchor = last && last > p.activatedAt ? last : p.activatedAt
      if (dueAt(p.review.schedule, now, anchor)) await this.startReview(p.id, 'schedule').catch((e: unknown) => this.emit('error-log', e))
    }
  }

  /** The engineer clicked Run now. Returns the review, or the open one that already covers the pipeline. */
  runNow(pipelineId: string): Promise<string> {
    return this.startReview(pipelineId, 'manual')
  }

  nextRunAt(schedule: string): string | null {
    try {
      return nextRunAt(schedule, this.now())?.toISOString() ?? null
    } catch {
      return null
    }
  }

  /** The pre-check of the next review, without storing anything or opening Claude. */
  async dryRun(pipelineId: string): Promise<PrecheckSnapshot> {
    const review = await this.o.pipelines.reviewDefinition(pipelineId)
    const now = this.now()
    const lastEnd = await this.o.reviews.lastCoveredEnd(pipelineId)
    const window = reviewWindow({ now, lastEnd, initialMs: review.window.initialMs, maxMs: review.window.maxMs })
    return runPrecheck({
      review,
      api: await this.o.precheckApi(review.source.connection),
      from: window.from,
      to: window.to,
      now,
      findings: await this.o.signatures.openFindings(pipelineId),
      firstReview: lastEnd === null
    })
  }

  list(limit = 100, pipelineId?: string): Promise<ReviewSummary[]> {
    return this.o.reviews.list(limit, pipelineId)
  }

  get(id: string): Promise<ReviewSummary | undefined> {
    return this.o.reviews.get(id)
  }

  /** One start at a time per pipeline, so the schedule and Run now never open two reviews. */
  private readonly starting = new Map<string, Promise<string>>()

  private startReview(pipelineId: string, trigger: 'schedule' | 'manual'): Promise<string> {
    const inFlight = this.starting.get(pipelineId)
    if (inFlight) return inFlight
    const work = this.doStartReview(pipelineId, trigger).finally(() => this.starting.delete(pipelineId))
    this.starting.set(pipelineId, work)
    return work
  }

  private async doStartReview(pipelineId: string, trigger: 'schedule' | 'manual'): Promise<string> {
    const open = await this.o.reviews.open(pipelineId)
    if (open) return open.id
    const review = await this.o.pipelines.reviewDefinition(pipelineId)
    const now = this.now()
    const lastEnd = await this.o.reviews.lastCoveredEnd(pipelineId)
    const window = reviewWindow({ now, lastEnd, initialMs: review.window.initialMs, maxMs: review.window.maxMs })
    const id = await this.o.reviews.create({ pipelineId, trigger, windowStart: window.from, windowEnd: window.to, createdAt: now })
    this.emit('reviews-changed')
    try {
      const findings = await this.o.signatures.openFindings(pipelineId)
      const precheck = {
        ...(await runPrecheck({
          review,
          api: await this.o.precheckApi(review.source.connection),
          from: window.from,
          to: window.to,
          now,
          findings,
          firstReview: lastEnd === null
        })),
        windowReason: window.reason
      }
      // Rechecks the pre-check settled on its own: no Claude needed to quiet or reopen them.
      let moved = false
      for (const r of precheck.rechecks) {
        if (!r.action) continue
        await this.o.signatures.setStatus(r.signatureId, r.action)
        moved = true
      }
      if (moved) this.emit('signatures-changed')
      if (!precheck.worthReviewing) {
        await this.o.reviews.update(id, { status: 'skipped_no_changes', precheck, finishedAt: this.now() })
        await this.finished(id)
        return id
      }
      const runId = randomUUID()
      await this.o.runs.create({ id: runId, name: `${review.name} · review · ${formatStamp(now)}`, kind: 'review', cwd: this.o.appRoot, status: 'queued', pipelineId })
      await this.o.reviews.update(id, { status: 'reviewing', precheck, runId })
      this.emit('reviews-changed')
      this.serial(() => this.drain())
    } catch (error) {
      await this.o.reviews.update(id, { status: 'failed', error: message(error), finishedAt: this.now() })
      await this.finished(id)
    }
    return id
  }

  private serial(work: () => Promise<void>): void {
    this.chain = this.chain.then(work).catch((error: unknown) => {
      this.emit('error-log', error)
    })
  }

  /** Starts queued review sessions while there is room and a provider is ready. */
  private async drain(): Promise<void> {
    while (this.started && this.o.engine.canStart()) {
      if ((await this.o.runs.countByStatus('review', 'running')) >= (this.o.maxConcurrent ?? 1)) return
      const next = await this.o.runs.nextQueued('review')
      if (!next) return
      await this.launch(next)
    }
  }

  private async launch(run: RunSummary): Promise<void> {
    const summary = await this.o.reviews.byRun(run.id)
    try {
      if (!summary?.pipelineId || !summary.precheck) throw new Error('the review of this run was deleted')
      const review = await this.o.pipelines.reviewDefinition(summary.pipelineId)
      const built = buildReviewLaunch({
        review,
        catalog: this.o.catalog(),
        appRoot: this.o.appRoot,
        precheck: summary.precheck,
        window: { from: summary.windowStart, to: summary.windowEnd, reason: summary.precheck.windowReason ?? 'since the last review' },
        known: await this.known(summary.pipelineId),
        dashboardUrl: review.source.dashboard ? (this.o.dashboardUrl?.(review.source.connection, review.source.dashboard) ?? null) : null
      })
      if (!built.ok) throw new Error(built.error)
      await this.o.engine.startQueued(run.id, { cwd: built.cwd, spec: built.spec, prompt: built.prompt })
    } catch (error) {
      await this.o.engine.failQueued(run.id, message(error))
      if (summary) {
        await this.o.reviews.update(summary.id, { status: 'failed', error: message(error), finishedAt: this.now() })
        await this.finished(summary.id)
      }
    }
  }

  private async known(pipelineId: string): Promise<KnownFinding[]> {
    const open = new Map((await this.o.signatures.openFindings(pipelineId)).map((f) => [f.signatureId, f]))
    const cards = await this.o.signatures.findingsOf(pipelineId)
    return cards.map((s) => {
      const f = open.get(s.id)
      return {
        id: s.fingerprint.split(':').slice(2).join(':'),
        title: s.normalizedMessage,
        status: s.status,
        severity: s.verdict?.severity ?? null,
        ticket: s.jiraKey,
        envs: s.env,
        fixVersion: f?.fixVersion ?? null,
        lastSeen: s.lastSeen,
        recheck: f?.recheck.query ?? null
      }
    })
  }

  private async runUpdated(run: RunSummary): Promise<void> {
    const summary = await this.o.reviews.byRun(run.id)
    if (!summary) return
    if (run.status === 'completed') {
      const ending = `${run.id}@${run.endedAt}`
      if (this.applied.has(ending)) return
      this.applied.add(ending)
      await this.apply(summary, run)
    } else if (ENDED_WITHOUT_RESULT.includes(run.status) && summary.status === 'reviewing') {
      const structured = ((await this.o.runs.result(run.id)) as { structuredOutput?: unknown } | undefined)?.structuredOutput
      await this.o.reviews.update(summary.id, {
        status: 'failed',
        error: structured === undefined || structured === null ? `the review session ended (${run.status}) without the structured result` : (run.error ?? run.status),
        finishedAt: this.now()
      })
      await this.finished(summary.id)
    }
    if (run.status !== 'running' && run.status !== 'queued') await this.drain()
  }

  private async apply(summary: ReviewSummary, run: RunSummary): Promise<void> {
    if (!summary.pipelineId) return
    const review = await this.o.pipelines.reviewDefinition(summary.pipelineId)
    const raw = ((await this.o.runs.result(run.id)) as { structuredOutput?: unknown } | undefined)?.structuredOutput
    const result = parseReviewResult(raw, { maxFindings: review.limits.maxFindingsPerRun })
    if (!result) {
      await this.o.reviews.update(summary.id, { status: 'failed', error: 'the review session ended without the structured result', finishedAt: this.now() })
      await this.finished(summary.id)
      return
    }
    for (const f of result.findings) {
      const saved = await this.o.signatures.upsertFinding(summary.pipelineId, review.name, f, this.now())
      if (f.ticket.action === 'linked' && f.ticket.key) await this.o.signatures.linkTicket(saved.signature.id, f.ticket.key, null)
    }
    const folder = this.writeFolder(review, summary, result)
    await this.o.reviews.update(summary.id, { status: 'done', result, reportMarkdown: result.reportMarkdown, folder, error: null, finishedAt: this.now() })
    this.emit('signatures-changed')
    await this.finished(summary.id)
  }

  /** REPORT.md, one draft per finding and the attachments. Names that would leave the folder are skipped. */
  private writeFolder(review: ReviewPipeline, summary: ReviewSummary, result: ReviewResult): string {
    const stamp = formatStamp(new Date(summary.createdAt)).replace(' ', '-').replace(':', '')
    const folder = join(this.o.reviewsDir, review.name, stamp)
    const write = (name: string, content: string) => {
      const target = resolve(folder, name)
      const rel = relative(folder, target)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content)
    }
    mkdirSync(folder, { recursive: true })
    write('REPORT.md', result.reportMarkdown)
    for (const f of result.findings) if (f.ticket.draftMarkdown) write(join(f.ticket.action === 'comment' && f.ticket.key ? 'comments' : 'tickets', `${f.ticket.action === 'comment' && f.ticket.key ? f.ticket.key : f.id}.md`), f.ticket.draftMarkdown)
    for (const a of result.attachments) write(a.name, a.content)
    return folder
  }

  private async finished(reviewId: string): Promise<void> {
    this.emit('reviews-changed')
    const summary = await this.o.reviews.get(reviewId)
    if (summary) this.emit('review-finished', summary)
  }

  /** After a restart: pre-checks cut short fail, and reviews whose session already ended without a result too. */
  private async reconcile(): Promise<void> {
    await this.o.reviews.failOrphanedPrechecks()
    for (const r of await this.o.reviews.reviewing()) {
      const run = r.runId ? await this.o.runs.get(r.runId) : undefined
      if (!run) {
        await this.o.reviews.update(r.id, { status: 'failed', error: 'the review session was deleted', finishedAt: this.now() })
      } else if (run.status === 'completed') {
        await this.apply(r, run)
      } else if (ENDED_WITHOUT_RESULT.includes(run.status)) {
        await this.o.reviews.update(r.id, { status: 'failed', error: `the review session ended (${run.status}); resume it from Runs to finish`, finishedAt: this.now() })
      }
    }
    this.emit('reviews-changed')
    await this.drain()
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
