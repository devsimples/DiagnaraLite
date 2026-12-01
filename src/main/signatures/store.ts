import { and, desc, eq, getTableColumns, gte, inArray, lt, sql } from 'drizzle-orm'
import type { LogEvent, SignatureStatus, SignatureSummary } from '@shared/signals'
import type { Verdict } from '@shared/verdict'
import type { Orm } from '../db/client'
import { signatureHits, signatures } from '../db/schema'
import { wordSearch } from '../db/text-search'

const MAX_SAMPLES = 5
const MINUTE = 60_000

/** Events of one tick that share a fingerprint. */
export interface SignatureGroup {
  fingerprint: string
  normalizedMessage: string
  service: string | null
  env: string | null
  errorKind: string | null
  events: LogEvent[]
}

export interface IngestResult {
  /** Signatures seen for the first time, outside the baseline. These get investigated. */
  created: SignatureSummary[]
  /** Resolved signatures that came back. */
  regressions: SignatureSummary[]
}

/** Filters of signature_search. All given filters must match. */
export interface SignatureQuery {
  text?: string
  service?: string
  statuses?: SignatureStatus[]
  /** Linked ticket key, case-insensitive. */
  ticket?: string
  limit?: number
}

type Row = typeof signatures.$inferSelect & { latestRunId?: string | null }

// Written by hand: Drizzle prints columns without the table inside sql``, which would compare runs with itself.
const latestRunId = sql<string | null>`(select r.id from runs r where r.signature_id = "signatures"."id" order by r.created_at desc limit 1)`
const columnsWithRun = { ...getTableColumns(signatures), latestRunId }

function toSummary(row: Row, recentHits: number[] = []): SignatureSummary {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    service: row.service,
    env: row.env,
    errorKind: row.errorKind,
    normalizedMessage: row.normalizedMessage,
    occurrences: row.occurrences,
    firstSeen: row.firstSeen.toISOString(),
    lastSeen: row.lastSeen.toISOString(),
    baseline: row.baseline,
    status: row.status as SignatureStatus,
    firstPipelineId: row.firstPipelineId,
    jiraKey: row.jiraKey,
    recentHits,
    verdict: (row.verdict as Verdict | null) ?? null,
    latestRunId: row.latestRunId ?? null
  }
}

const minuteOf = (ts: string) => Math.floor(new Date(ts).getTime() / MINUTE) * MINUTE

/** Dedup storage (ADR 0004): one row per fingerprint, occurrence counts and per-minute hits. */
export class SignatureStore {
  constructor(private readonly orm: Orm) {}

  async ingest(pipelineId: string, groups: SignatureGroup[], opts: { baseline: boolean }): Promise<IngestResult> {
    const created: SignatureSummary[] = []
    const regressions: SignatureSummary[] = []
    const fingerprints = groups.map((g) => g.fingerprint)
    const previous = new Map(
      fingerprints.length === 0
        ? []
        : (
            await this.orm
              .select({ fingerprint: signatures.fingerprint, status: signatures.status })
              .from(signatures)
              .where(inArray(signatures.fingerprint, fingerprints))
          ).map((r) => [r.fingerprint, r.status] as const)
    )

    for (const group of groups) {
      if (group.events.length === 0) continue
      const times = group.events.map((e) => new Date(e.ts).getTime())
      const firstSeen = new Date(Math.min(...times))
      const lastSeen = new Date(Math.max(...times))
      const count = group.events.length

      const [row] = await this.orm
        .insert(signatures)
        .values({
          fingerprint: group.fingerprint,
          firstPipelineId: pipelineId,
          service: group.service,
          env: group.env,
          errorKind: group.errorKind,
          normalizedMessage: group.normalizedMessage,
          sampleEvents: group.events.slice(0, MAX_SAMPLES),
          occurrences: count,
          firstSeen,
          lastSeen,
          baseline: opts.baseline,
          status: opts.baseline ? 'baseline' : 'new'
        })
        .onConflictDoUpdate({
          target: signatures.fingerprint,
          set: {
            occurrences: sql`${signatures.occurrences} + ${count}`,
            firstSeen: sql`least(${signatures.firstSeen}, ${firstSeen.toISOString()}::timestamptz)`,
            lastSeen: sql`greatest(${signatures.lastSeen}, ${lastSeen.toISOString()}::timestamptz)`,
            status: opts.baseline ? sql`${signatures.status}` : sql`case when ${signatures.status} = 'resolved' then 'regression' else ${signatures.status} end`
          }
        })
        .returning({ ...getTableColumns(signatures), inserted: sql<boolean>`(xmax = 0)` })

      if (!row) continue
      const { inserted, ...saved } = row
      await this.addHits(saved.id, group.events)
      if (inserted && !opts.baseline) created.push(toSummary(saved))
      if (!inserted && !opts.baseline && previous.get(group.fingerprint) === 'resolved') regressions.push(toSummary(saved))
    }
    return { created, regressions }
  }

  async list(opts: { limit: number; statuses?: SignatureStatus[]; withHitsSince?: Date }): Promise<SignatureSummary[]> {
    const rows = await this.orm
      .select(columnsWithRun)
      .from(signatures)
      .where(opts.statuses?.length ? inArray(signatures.status, opts.statuses) : undefined)
      .orderBy(desc(signatures.lastSeen))
      .limit(opts.limit)
    if (!opts.withHitsSince) return rows.map((r) => toSummary(r))
    const since = opts.withHitsSince
    const now = new Date()
    return Promise.all(rows.map(async (r) => toSummary(r, await this.hits(r.id, since, now))))
  }

  async get(id: string): Promise<SignatureSummary | undefined> {
    const [row] = await this.orm.select(columnsWithRun).from(signatures).where(eq(signatures.id, id))
    return row ? toSummary(row) : undefined
  }

  async samples(id: string): Promise<LogEvent[]> {
    const [row] = await this.orm.select({ samples: signatures.sampleEvents }).from(signatures).where(eq(signatures.id, id))
    return (row?.samples as LogEvent[] | undefined) ?? []
  }

  async setStatus(id: string, status: SignatureStatus): Promise<void> {
    await this.orm
      .update(signatures)
      .set({ status, statusBeforeInvestigation: null, ...(status === 'resolved' ? { resolvedAt: new Date() } : {}) })
      .where(eq(signatures.id, id))
  }

  /** An investigation took the signature. The status it had, such as `regression`, is kept for the prompt and for release. */
  async markInvestigating(id: string): Promise<void> {
    await this.orm
      .update(signatures)
      .set({
        status: 'investigating',
        statusBeforeInvestigation: sql`case when ${signatures.status} = 'investigating' then ${signatures.statusBeforeInvestigation} else ${signatures.status} end`
      })
      .where(eq(signatures.id, id))
  }

  /** The status the signature had before its current investigation, or null when it is not being investigated. */
  async statusBeforeInvestigation(id: string): Promise<SignatureStatus | null> {
    const [row] = await this.orm.select({ status: signatures.status, before: signatures.statusBeforeInvestigation }).from(signatures).where(eq(signatures.id, id))
    return row?.status === 'investigating' ? ((row.before as SignatureStatus | null) ?? null) : null
  }

  /** The investigation ended without a verdict: the signature gets back the status it had before. Returns false when it was not being investigated. */
  async releaseInvestigation(id: string): Promise<boolean> {
    const rows = await this.orm
      .update(signatures)
      .set({ status: sql`coalesce(${signatures.statusBeforeInvestigation}, 'new')`, statusBeforeInvestigation: null })
      .where(and(eq(signatures.id, id), eq(signatures.status, 'investigating')))
      .returning({ id: signatures.id })
    return rows.length > 0
  }

  /** Signatures left in `investigating` without an open run, for example after the app closed mid-run. Returns how many. */
  async releaseOrphanedInvestigations(): Promise<number> {
    const rows = await this.orm
      .update(signatures)
      .set({ status: sql`coalesce(${signatures.statusBeforeInvestigation}, 'new')`, statusBeforeInvestigation: null })
      .where(
        and(
          eq(signatures.status, 'investigating'),
          sql`not exists (select 1 from runs r where r.signature_id = "signatures"."id" and r.status in ('queued', 'running', 'waiting_human'))`
        )
      )
      .returning({ id: signatures.id })
    return rows.length
  }

  async setVerdict(id: string, verdict: Verdict, status: SignatureStatus): Promise<void> {
    await this.orm.update(signatures).set({ verdict, status, statusBeforeInvestigation: null }).where(eq(signatures.id, id))
  }

  /** Called by the link_ticket tool once the ticket really exists (spec D4). */
  async linkTicket(id: string, key: string, url: string | null): Promise<void> {
    await this.orm.update(signatures).set({ jiraKey: key, jiraUrl: url, status: 'ticketed', statusBeforeInvestigation: null }).where(eq(signatures.id, id))
  }

  /** Status of the signatures that already exist, by fingerprint. Reads only: the dry run uses it to tell new from known. */
  async statusesOf(fingerprints: string[]): Promise<Map<string, SignatureStatus>> {
    if (!fingerprints.length) return new Map()
    const rows = await this.orm
      .select({ fingerprint: signatures.fingerprint, status: signatures.status })
      .from(signatures)
      .where(inArray(signatures.fingerprint, fingerprints))
    return new Map(rows.map((r) => [r.fingerprint, r.status as SignatureStatus]))
  }

  /** Signatures matching words of the text in the message or error kind, best matches first. For signature_search. */
  async search(query: SignatureQuery): Promise<SignatureSummary[]> {
    const conditions = []
    const text = query.text ? wordSearch(query.text, [signatures.normalizedMessage, signatures.errorKind]) : undefined
    if (text) conditions.push(text.where)
    if (query.service) conditions.push(eq(signatures.service, query.service))
    if (query.statuses?.length) conditions.push(inArray(signatures.status, query.statuses))
    if (query.ticket) conditions.push(sql`upper(${signatures.jiraKey}) = ${query.ticket.toUpperCase()}`)
    const rows = await this.orm
      .select(columnsWithRun)
      .from(signatures)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(...(text ? [desc(text.score)] : []), desc(signatures.lastSeen))
      .limit(query.limit ?? 20)
    return rows.map((r) => toSummary(r))
  }

  /** Occurrences per minute in [from, to), oldest first, zero-filled. */
  async hits(id: string, from: Date, to: Date): Promise<number[]> {
    const start = Math.floor(from.getTime() / MINUTE) * MINUTE
    const end = Math.ceil(to.getTime() / MINUTE) * MINUTE
    const rows = await this.orm
      .select({ bucket: signatureHits.bucket, count: signatureHits.count })
      .from(signatureHits)
      .where(and(eq(signatureHits.signatureId, id), gte(signatureHits.bucket, new Date(start)), lt(signatureHits.bucket, new Date(end))))
    const series = new Array<number>(Math.max(0, (end - start) / MINUTE)).fill(0)
    for (const r of rows) series[(r.bucket.getTime() - start) / MINUTE] = r.count
    return series
  }

  private async addHits(signatureId: string, events: LogEvent[]): Promise<void> {
    const buckets = new Map<number, number>()
    for (const e of events) buckets.set(minuteOf(e.ts), (buckets.get(minuteOf(e.ts)) ?? 0) + 1)
    for (const [bucket, count] of buckets) {
      await this.orm
        .insert(signatureHits)
        .values({ signatureId, bucket: new Date(bucket), count })
        .onConflictDoUpdate({ target: [signatureHits.signatureId, signatureHits.bucket], set: { count: sql`${signatureHits.count} + ${count}` } })
    }
  }
}
