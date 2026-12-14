import { and, desc, eq, inArray } from 'drizzle-orm'
import type { PrecheckSnapshot, ReviewResult, ReviewStatus, ReviewSummary } from '@shared/reviews'
import type { Orm } from '../db/client'
import { pipelines, reviews } from '../db/schema'

export interface ReviewPatch {
  status?: ReviewStatus
  runId?: string | null
  precheck?: PrecheckSnapshot
  result?: ReviewResult
  reportMarkdown?: string
  folder?: string
  error?: string | null
  finishedAt?: Date
}

/** A review still in progress: its pre-check or its Claude session has not finished. */
export const OPEN_REVIEW_STATUSES: ReviewStatus[] = ['prechecking', 'reviewing']
/** A review whose window counts as covered: the next one starts where it ended. */
const COVERED: ReviewStatus[] = ['done', 'skipped_no_changes']

const columns = {
  review: reviews,
  pipelineName: pipelines.name
}

type Row = { review: typeof reviews.$inferSelect; pipelineName: string | null }

const toSummary = ({ review: r, pipelineName }: Row): ReviewSummary => ({
  id: r.id,
  pipelineId: r.pipelineId,
  pipelineName,
  runId: r.runId,
  status: r.status,
  trigger: r.trigger,
  windowStart: r.windowStart.toISOString(),
  windowEnd: r.windowEnd.toISOString(),
  createdAt: r.createdAt.toISOString(),
  finishedAt: r.finishedAt?.toISOString() ?? null,
  folder: r.folder,
  error: r.error,
  precheck: (r.precheck as PrecheckSnapshot | null) ?? null,
  result: (r.result as ReviewResult | null) ?? null,
  reportMarkdown: r.reportMarkdown
})

/** Rows of the `reviews` table (ADR 0011). */
export class ReviewRepository {
  constructor(private readonly orm: Orm) {}

  async create(input: { pipelineId: string; trigger: 'schedule' | 'manual'; windowStart: Date; windowEnd: Date; createdAt: Date }): Promise<string> {
    const [row] = await this.orm
      .insert(reviews)
      .values({ ...input, status: 'prechecking' })
      .returning({ id: reviews.id })
    return (row as { id: string }).id
  }

  async update(id: string, patch: ReviewPatch): Promise<void> {
    await this.orm.update(reviews).set(patch).where(eq(reviews.id, id))
  }

  async get(id: string): Promise<ReviewSummary | undefined> {
    const [row] = await this.select().where(eq(reviews.id, id))
    return row ? toSummary(row) : undefined
  }

  async list(limit: number, pipelineId?: string): Promise<ReviewSummary[]> {
    const rows = await this.select()
      .where(pipelineId ? eq(reviews.pipelineId, pipelineId) : undefined)
      .orderBy(desc(reviews.createdAt))
      .limit(limit)
    return rows.map(toSummary)
  }

  async byRun(runId: string): Promise<ReviewSummary | undefined> {
    const [row] = await this.select().where(eq(reviews.runId, runId))
    return row ? toSummary(row) : undefined
  }

  /** The review of this pipeline still in its pre-check or its Claude session. */
  async open(pipelineId: string): Promise<ReviewSummary | undefined> {
    const [row] = await this.select()
      .where(and(eq(reviews.pipelineId, pipelineId), inArray(reviews.status, OPEN_REVIEW_STATUSES)))
      .orderBy(desc(reviews.createdAt))
      .limit(1)
    return row ? toSummary(row) : undefined
  }

  /** End of the window of the last review that covered it, where the next one starts. */
  async lastCoveredEnd(pipelineId: string): Promise<Date | null> {
    const [row] = await this.orm
      .select({ end: reviews.windowEnd })
      .from(reviews)
      .where(and(eq(reviews.pipelineId, pipelineId), inArray(reviews.status, COVERED)))
      .orderBy(desc(reviews.windowEnd))
      .limit(1)
    return row?.end ?? null
  }

  /** When the last review of this pipeline started, whatever its outcome. Anchors the schedule. */
  async lastStarted(pipelineId: string): Promise<Date | null> {
    const [row] = await this.orm.select({ at: reviews.createdAt }).from(reviews).where(eq(reviews.pipelineId, pipelineId)).orderBy(desc(reviews.createdAt)).limit(1)
    return row?.at ?? null
  }

  /** Pre-checks cut short when the app closed. Reviews in their session follow their run instead. */
  async failOrphanedPrechecks(): Promise<number> {
    const rows = await this.orm
      .update(reviews)
      .set({ status: 'failed', error: 'Lite closed during the pre-check', finishedAt: new Date() })
      .where(eq(reviews.status, 'prechecking'))
      .returning({ id: reviews.id })
    return rows.length
  }

  /** Reviews whose session is still referenced as open. */
  async reviewing(): Promise<ReviewSummary[]> {
    const rows = await this.select().where(eq(reviews.status, 'reviewing'))
    return rows.map(toSummary)
  }

  private select() {
    return this.orm.select(columns).from(reviews).leftJoin(pipelines, eq(pipelines.id, reviews.pipelineId)).$dynamic()
  }
}
