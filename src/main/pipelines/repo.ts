import { and, count, desc, eq, inArray, notInArray } from 'drizzle-orm'
import type { PipelineStatus, PipelineSummary, TickSummary } from '@shared/pipelines'
import { FINAL_STATUSES } from '@shared/runs'
import type { Orm } from '../db/client'
import { pipelines, reviews, runs, ticks } from '../db/schema'
import { OPEN_REVIEW_STATUSES } from '../reviews/repo'
import type { ReviewPipeline } from '../reviews/schema'
import { parseAnyPipelineYaml, parsePipelineYaml, type Pipeline } from './schema'

/** Where the poller left off, stored in `pipelines.source_cursor`. */
export interface SourceCursor {
  /** End of the last window read, ISO. */
  lastTs: string
  /** Event ids already read inside the overlap window. */
  seenIds: string[]
  /** The last read was cut by the page budget: the next one starts exactly at lastTs, without overlap. */
  exact?: boolean
  /** Set once the baseline window was recorded. */
  baselineDoneAt?: string
}

type Row = typeof pipelines.$inferSelect
type TickRow = typeof ticks.$inferSelect

const toTick = (t: TickRow): TickSummary => ({
  id: t.id,
  startedAt: t.startedAt.toISOString(),
  finishedAt: t.finishedAt?.toISOString() ?? null,
  eventsFetched: t.eventsFetched,
  newSignatures: t.newSignatures,
  error: t.error
})

/** Turns the unique violation on `pipelines.name` into a message the engineer can act on. */
const nameTaken =
  (name: string) =>
  (e: unknown): never => {
    const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code
    if (code === '23505') throw new Error(`a pipeline named ${name} already exists`)
    throw e
  }

export class PipelineValidationError extends Error {
  constructor(readonly errors: { path: string; message: string }[]) {
    super(errors.map((e) => `${e.path}: ${e.message}`).join('; '))
  }
}

export class PipelineRepository {
  constructor(private readonly orm: Orm) {}

  async create(yaml: string): Promise<PipelineSummary> {
    const parsed = this.mustParseAny(yaml)
    const [row] = await this.orm.insert(pipelines).values({ name: parsed.name, yaml, status: 'draft' }).returning().catch(nameTaken(parsed.name))
    return this.summary(row as Row)
  }

  async update(id: string, yaml: string): Promise<PipelineSummary> {
    const parsed = this.mustParseAny(yaml)
    const [row] = await this.orm
      .update(pipelines)
      .set({ name: parsed.name, yaml, updatedAt: new Date() })
      .where(eq(pipelines.id, id))
      .returning()
      .catch(nameTaken(parsed.name))
    if (!row) throw new Error(`pipeline not found: ${id}`)
    return this.summary(row)
  }

  async delete(id: string): Promise<void> {
    await this.orm.delete(pipelines).where(eq(pipelines.id, id))
  }

  async get(id: string): Promise<PipelineSummary | undefined> {
    const [row] = await this.orm.select().from(pipelines).where(eq(pipelines.id, id))
    return row ? this.summary(row) : undefined
  }

  async list(): Promise<PipelineSummary[]> {
    const rows = await this.orm.select().from(pipelines).orderBy(pipelines.name)
    return Promise.all(rows.map((r) => this.summary(r)))
  }

  async listActive(): Promise<{ id: string; pipeline: Pipeline }[]> {
    const rows = await this.orm.select().from(pipelines).where(eq(pipelines.status, 'active'))
    return rows.flatMap((r) => {
      const parsed = parsePipelineYaml(r.yaml)
      return parsed.ok ? [{ id: r.id, pipeline: parsed.pipeline }] : []
    })
  }

  /** Active review pipelines with the time they were last activated or changed, which anchors their schedule. */
  async listActiveReviews(): Promise<{ id: string; review: ReviewPipeline; activatedAt: Date }[]> {
    const rows = await this.orm.select().from(pipelines).where(eq(pipelines.status, 'active'))
    return rows.flatMap((r) => {
      const parsed = parseAnyPipelineYaml(r.yaml)
      return parsed.ok && parsed.kind === 'review' ? [{ id: r.id, review: parsed.review, activatedAt: r.updatedAt }] : []
    })
  }

  async reviewDefinition(id: string): Promise<ReviewPipeline> {
    const [row] = await this.orm.select({ yaml: pipelines.yaml }).from(pipelines).where(eq(pipelines.id, id))
    if (!row) throw new Error(`pipeline not found: ${id}`)
    const parsed = parseAnyPipelineYaml(row.yaml)
    if (!parsed.ok) throw new PipelineValidationError(parsed.errors)
    if (parsed.kind !== 'review') throw new Error('this pipeline watches logs; it has no review')
    return parsed.review
  }

  async definition(id: string): Promise<Pipeline> {
    const [row] = await this.orm.select({ yaml: pipelines.yaml }).from(pipelines).where(eq(pipelines.id, id))
    if (!row) throw new Error(`pipeline not found: ${id}`)
    return this.mustParse(row.yaml)
  }

  async setStatus(id: string, status: PipelineStatus): Promise<void> {
    await this.orm.update(pipelines).set({ status, updatedAt: new Date() }).where(eq(pipelines.id, id))
  }

  async cursor(id: string): Promise<SourceCursor | null> {
    const [row] = await this.orm.select({ cursor: pipelines.sourceCursor }).from(pipelines).where(eq(pipelines.id, id))
    return (row?.cursor as SourceCursor | null | undefined) ?? null
  }

  async setCursor(id: string, cursor: SourceCursor): Promise<void> {
    await this.orm.update(pipelines).set({ sourceCursor: cursor }).where(eq(pipelines.id, id))
  }

  async startTick(pipelineId: string, startedAt: Date): Promise<string> {
    const [row] = await this.orm.insert(ticks).values({ pipelineId, startedAt }).returning({ id: ticks.id })
    return (row as { id: string }).id
  }

  async finishTick(id: string, result: { eventsFetched: number; newSignatures: number; error?: string }): Promise<void> {
    await this.orm
      .update(ticks)
      .set({ finishedAt: new Date(), eventsFetched: result.eventsFetched, newSignatures: result.newSignatures, error: result.error ?? null })
      .where(eq(ticks.id, id))
  }

  async ticks(pipelineId: string, limit: number): Promise<TickSummary[]> {
    const rows = await this.orm.select().from(ticks).where(eq(ticks.pipelineId, pipelineId)).orderBy(desc(ticks.startedAt)).limit(limit)
    return rows.map(toTick)
  }

  private mustParseAny(yaml: string): { name: string } {
    const parsed = parseAnyPipelineYaml(yaml)
    if (!parsed.ok) throw new PipelineValidationError(parsed.errors)
    return parsed.kind === 'review' ? parsed.review : parsed.pipeline
  }

  private mustParse(yaml: string): Pipeline {
    const parsed = parsePipelineYaml(yaml)
    if (!parsed.ok) throw new PipelineValidationError(parsed.errors)
    return parsed.pipeline
  }

  private async summary(row: Row): Promise<PipelineSummary> {
    const parsed = parseAnyPipelineYaml(row.yaml)
    const log = parsed.ok && parsed.kind === 'log' ? parsed.pipeline : undefined
    const review = parsed.ok && parsed.kind === 'review' ? parsed.review : undefined
    const [last] = await this.ticks(row.id, 1)
    const [open] = await this.orm
      .select({ n: count() })
      .from(runs)
      .where(and(eq(runs.pipelineId, row.id), notInArray(runs.status, [...FINAL_STATUSES])))
    const [openReview] = review
      ? await this.orm
          .select({ n: count() })
          .from(reviews)
          .where(and(eq(reviews.pipelineId, row.id), inArray(reviews.status, OPEN_REVIEW_STATUSES)))
      : []
    const reviewing = (openReview?.n ?? 0) > 0
    return {
      id: row.id,
      kind: review ? 'review' : 'log',
      name: row.name,
      status: row.status,
      yaml: row.yaml,
      description: (log ?? review)?.description ?? null,
      query: log?.source.query ?? null,
      connection: (log ?? review)?.source.connection ?? null,
      intervalMs: log?.source.intervalMs ?? null,
      schedule: review?.schedule ?? null,
      lastTick: last ?? null,
      nextRunAt: null,
      running: reviewing,
      openRuns: open?.n ?? 0,
      updatedAt: row.updatedAt.toISOString()
    }
  }
}
