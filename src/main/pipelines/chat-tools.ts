import type { DryRunResult, PipelineReview, PipelineSummary, PipelineValidation } from '@shared/pipelines'
import type { PrecheckSnapshot } from '@shared/reviews'
import type { RunKind } from '@shared/runs'
import { parseDuration } from './schema'
import type { ChatCatalog } from './service'

/** What the chat tools need from PipelineService. */
export interface PipelineChatService {
  chatCatalog(): Promise<ChatCatalog>
  chatSchema(): { jsonSchema: unknown; example: string }
  validate(yaml: string): PipelineValidation
  createFromChat(yaml: string): Promise<PipelineSummary>
  updateFromChat(id: string, yaml: string): Promise<PipelineSummary>
  review(id: string): Promise<PipelineReview>
  list(): Promise<PipelineSummary[]>
  dryRun(id: string, lookbackMs?: number): Promise<DryRunResult>
  runNow(id: string): Promise<void>
  isActive(id: string): Promise<boolean>
  /** The same pause and activate as the Pipelines page buttons. */
  pause(id: string): Promise<void>
  activate(id: string): Promise<void>
  kindOf(id: string): Promise<'log' | 'review'>
  /** The pre-check of a review pipeline (ADR 0011). */
  reviewDryRun(id: string): Promise<PrecheckSnapshot>
}

const MAX_DRY_RUN_MS = 24 * 3_600_000

export interface PipelineRef {
  id: string
  name: string
}
export interface SkippedPipeline {
  id: string
  name?: string
  reason: string
}
export interface PauseResult {
  paused: PipelineRef[]
  skipped: SkippedPipeline[]
}
export interface StartResult {
  started: PipelineRef[]
  skipped: SkippedPipeline[]
}
const NEXT_STEP =
  'The engineer reviews the pipeline in the review card below this tool call and clicks Activate there. ' +
  'Tell them what it does in one or two sentences. Never activate it yourself and do not send them to another page.'

/**
 * The pipeline tools of the Lite MCP server (story 004). Only the general chat may use them:
 * an investigation does not create or change pipelines.
 */
export class PipelineChatTools {
  constructor(private readonly deps: { service: () => PipelineChatService; runKind: (runId: string | undefined) => Promise<RunKind | undefined> }) {}

  catalog(runId: string | undefined) {
    return this.inChat(runId, (s) => s.chatCatalog())
  }

  schema(runId: string | undefined) {
    return this.inChat(runId, async (s) => s.chatSchema())
  }

  validate(runId: string | undefined, yaml: string) {
    return this.inChat(runId, async (s) => s.validate(yaml))
  }

  create(runId: string | undefined, yaml: string) {
    return this.inChat(runId, async (s) => this.withReview(s, await s.createFromChat(yaml)))
  }

  update(runId: string | undefined, id: string, yaml: string) {
    return this.inChat(runId, async (s) => this.withReview(s, await s.updateFromChat(id, yaml)))
  }

  list(runId: string | undefined) {
    return this.inChat(runId, async (s) =>
      (await s.list()).map((p) => ({
        id: p.id,
        kind: p.kind,
        name: p.name,
        status: p.status,
        connection: p.connection,
        ...(p.kind === 'review' ? { schedule: p.schedule } : { query: p.query, lastTick: p.lastTick }),
        nextRunAt: p.nextRunAt,
        running: p.running,
        openRuns: p.openRuns
      }))
    )
  }

  /**
   * `lookback` is a duration like 30m or 6h, at most a day. Without it, the pipeline's own lookback.
   * A review pipeline runs its pre-check instead: the window since its last review, no Claude.
   */
  dryRun(runId: string | undefined, id: string, lookback?: string) {
    return this.inChat(runId, async (s): Promise<DryRunResult | PrecheckSnapshot> => {
      if ((await s.kindOf(id)) === 'review') {
        if (lookback !== undefined) throw new Error('lookback: a review pipeline reads the window since its last review; leave lookback out')
        return s.reviewDryRun(id)
      }
      let ms: number | undefined
      if (lookback !== undefined) {
        ms = parseDuration(lookback)
        if (ms === undefined) throw new Error('lookback: use a number followed by m, h or d, like 30m')
        if (ms > MAX_DRY_RUN_MS) throw new Error('lookback: at most 24h')
      }
      return s.dryRun(id, ms)
    })
  }

  runNow(runId: string | undefined, id: string) {
    return this.inChat(runId, async (s) => {
      if (!(await s.isActive(id))) throw new Error('pipeline_run_now: the pipeline is not active. The engineer activates it in the review card.')
      await s.runNow(id)
      return { started: true }
    })
  }

  /** Pauses the active pipelines among `ids`. Pausing is reversible, so it needs no card: the engineer asked in the chat. */
  pause(runId: string | undefined, ids: string[]) {
    return this.inChat(runId, async (s): Promise<PauseResult> => {
      const result: PauseResult = { paused: [], skipped: [] }
      const byId = new Map((await s.list()).map((p) => [p.id, p]))
      for (const id of ids) {
        const p = byId.get(id)
        if (!p) result.skipped.push({ id, reason: 'pipeline not found' })
        else if (p.status === 'paused') result.skipped.push({ id, name: p.name, reason: 'already paused' })
        else if (p.status === 'draft') result.skipped.push({ id, name: p.name, reason: 'draft: never activated, nothing to pause' })
        else if (p.status === 'error') result.skipped.push({ id, name: p.name, reason: 'not running (error): nothing to pause' })
        else {
          await s.pause(id)
          result.paused.push({ id, name: p.name })
        }
      }
      return result
    })
  }

  /**
   * Starts again the paused or failed pipelines among `ids`, with the same checks as the Activate button.
   * A draft was never activated: the engineer reviews and activates it in the review card, never Claude.
   */
  start(runId: string | undefined, ids: string[]) {
    return this.inChat(runId, async (s): Promise<StartResult> => {
      const result: StartResult = { started: [], skipped: [] }
      const byId = new Map((await s.list()).map((p) => [p.id, p]))
      for (const id of ids) {
        const p = byId.get(id)
        if (!p) result.skipped.push({ id, reason: 'pipeline not found' })
        else if (p.status === 'active') result.skipped.push({ id, name: p.name, reason: 'already active' })
        else if (p.status === 'draft') result.skipped.push({ id, name: p.name, reason: 'draft: the engineer activates it in the review card' })
        else {
          try {
            await s.activate(id)
            result.started.push({ id, name: p.name })
          } catch (error) {
            result.skipped.push({ id, name: p.name, reason: error instanceof Error ? error.message : String(error) })
          }
        }
      }
      return result
    })
  }

  private async withReview(s: PipelineChatService, p: PipelineSummary) {
    const review = await s.review(p.id)
    return { id: p.id, name: p.name, status: p.status, summary: review.lines, problems: review.problems, next: NEXT_STEP }
  }

  private async inChat<T>(runId: string | undefined, work: (s: PipelineChatService) => Promise<T>): Promise<T> {
    if ((await this.deps.runKind(runId)) !== 'general_chat') {
      throw new Error('Pipeline tools work only in the general chat. An investigation does not create or change pipelines.')
    }
    return work(this.deps.service())
  }
}
