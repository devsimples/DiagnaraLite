import { and, count, countDistinct, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm'
import type { DashboardPipeline, DashboardStats } from '@shared/dashboard'
import type { RunStatus } from '@shared/runs'
import type { Orm } from '../db/client'
import { pipelines, runs, signatureHits, signatures, ticks } from '../db/schema'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const HOURS_CHARTED = 24
const DAYS_CHARTED = 14
const TOP_SERVICES = 6
const ATTENTION_LIMIT = 8
const ATTENTION_STATUSES: RunStatus[] = ['waiting_human', 'needs_attention']

/** YYYY-MM-DD in the machine's time zone, where the engineer reads the chart. */
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function lastLocalDays(now: Date, days: number): { keys: string[]; start: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
  const keys = Array.from({ length: days }, (_, i) => localDay(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)))
  return { keys, start }
}

const countBy = <K extends string>(rows: { key: string | null; n: number }[]) =>
  Object.fromEntries(rows.filter((r) => r.key !== null).map((r) => [r.key, Number(r.n)])) as Partial<Record<K, number>>

/** Every number the home dashboard shows, read in parallel. No Electron imports (ADR 0001). */
export async function loadDashboardStats(orm: Orm, now = new Date()): Promise<DashboardStats> {
  const [signatureStats, runStats, pipelineRows] = await Promise.all([
    loadSignatureStats(orm, now),
    loadRunStats(orm, now),
    loadPipelineSummaries(orm, new Date(now.getTime() - DAY))
  ])
  return { generatedAt: now.toISOString(), ...signatureStats, ...runStats, pipelines: pipelineRows }
}

async function loadSignatureStats(orm: Orm, now: Date) {
  // Whole hours, the current one last, so the chart and the service ranking cover the same window.
  const firstHour = Math.floor(now.getTime() / HOUR) * HOUR - (HOURS_CHARTED - 1) * HOUR
  const hitsSince = gte(signatureHits.bucket, new Date(firstHour))
  const hourOf = sql<number>`floor(extract(epoch from ${signatureHits.bucket}) / 3600)`
  const occurrences = sql<number>`sum(${signatureHits.count})`
  const verdictOf = sql<string | null>`${signatures.verdict} ->> 'verdict'`
  const days = lastLocalDays(now, DAYS_CHARTED)

  const [statusRows, [ticketed], hourRows, firstSeenRows, serviceRows, verdictRows] = await Promise.all([
    orm.select({ key: signatures.status, n: count() }).from(signatures).groupBy(signatures.status),
    orm.select({ n: count() }).from(signatures).where(isNotNull(signatures.jiraKey)),
    orm.select({ hour: hourOf, n: occurrences }).from(signatureHits).where(hitsSince).groupBy(hourOf),
    orm
      .select({ firstSeen: signatures.firstSeen })
      .from(signatures)
      .where(and(eq(signatures.baseline, false), gte(signatures.firstSeen, days.start))),
    orm
      .select({ service: sql<string>`coalesce(${signatures.service}, 'unknown')`, occurrences, signatures: countDistinct(signatures.id) })
      .from(signatureHits)
      .innerJoin(signatures, eq(signatures.id, signatureHits.signatureId))
      .where(hitsSince)
      .groupBy(sql`1`)
      .orderBy(desc(occurrences))
      .limit(TOP_SERVICES),
    orm.select({ key: verdictOf, n: count() }).from(signatures).where(isNotNull(signatures.verdict)).groupBy(verdictOf)
  ])

  const perHour = new Map(hourRows.map((r) => [Number(r.hour) * HOUR, Number(r.n)]))
  const perDay = new Map<string, number>()
  for (const { firstSeen } of firstSeenRows) perDay.set(localDay(firstSeen), (perDay.get(localDay(firstSeen)) ?? 0) + 1)

  return {
    signatureStatuses: countBy(statusRows),
    hourlyOccurrences: Array.from({ length: HOURS_CHARTED }, (_, i) => {
      const start = firstHour + i * HOUR
      return { start: new Date(start).toISOString(), count: perHour.get(start) ?? 0 }
    }),
    dailyNewSignatures: days.keys.map((day) => ({ day, count: perDay.get(day) ?? 0 })),
    topServices: serviceRows.map((r) => ({ service: r.service, occurrences: Number(r.occurrences), signatures: Number(r.signatures) })),
    verdicts: countBy(verdictRows),
    ticketed: Number(ticketed?.n ?? 0)
  } satisfies Partial<DashboardStats>
}

async function loadRunStats(orm: Orm, now: Date) {
  const since7d = new Date(now.getTime() - 7 * DAY)
  const isInvestigation = eq(runs.kind, 'investigation')

  const [statusRows, [totals], attentionRows] = await Promise.all([
    orm.select({ key: runs.status, n: count() }).from(runs).where(isInvestigation).groupBy(runs.status),
    orm
      .select({
        investigations7d: sql<number>`count(*) filter (where ${isInvestigation} and ${runs.createdAt} >= ${since7d})`,
        cost7d: sql<number>`coalesce(sum(${runs.costUsd}) filter (where ${runs.createdAt} >= ${since7d}), 0)`,
        cost30d: sql<number>`coalesce(sum(${runs.costUsd}), 0)`
      })
      .from(runs)
      .where(gte(runs.createdAt, new Date(now.getTime() - 30 * DAY))),
    orm
      .select({ id: runs.id, name: runs.name, kind: runs.kind, status: runs.status, createdAt: runs.createdAt })
      .from(runs)
      .where(inArray(runs.status, ATTENTION_STATUSES))
      .orderBy(desc(runs.createdAt))
      .limit(ATTENTION_LIMIT)
  ])

  return {
    investigations: { statuses: countBy(statusRows), last7d: Number(totals?.investigations7d ?? 0) },
    costUsd: { last7d: Number(totals?.cost7d ?? 0), last30d: Number(totals?.cost30d ?? 0) },
    attention: attentionRows.map((r) => ({ ...r, status: r.status as RunStatus, createdAt: r.createdAt.toISOString() }))
  } satisfies Partial<DashboardStats>
}

async function loadPipelineSummaries(orm: Orm, since: Date): Promise<DashboardPipeline[]> {
  const recent = orm
    .select({
      pipelineId: ticks.pipelineId,
      ticks: sql<number>`count(*)`.as('ticks'),
      failed: sql<number>`count(*) filter (where ${ticks.error} is not null)`.as('failed'),
      events: sql<number>`sum(${ticks.eventsFetched})`.as('events'),
      newSignatures: sql<number>`sum(${ticks.newSignatures})`.as('new_signatures')
    })
    .from(ticks)
    .where(gte(ticks.startedAt, since))
    .groupBy(ticks.pipelineId)
    .as('recent')
  // Written by hand: Drizzle prints columns without the table inside sql``, which would compare ticks with itself.
  const lastTick = sql<{ at: string; error: string | null } | null>`(
    select json_build_object('at', t.started_at, 'error', t.error) from ticks t
    where t.pipeline_id = "pipelines"."id" order by t.started_at desc limit 1)`

  const rows = await orm
    .select({
      id: pipelines.id,
      name: pipelines.name,
      status: pipelines.status,
      ticks: recent.ticks,
      failed: recent.failed,
      events: recent.events,
      newSignatures: recent.newSignatures,
      lastTick
    })
    .from(pipelines)
    .leftJoin(recent, eq(recent.pipelineId, pipelines.id))
    .orderBy(pipelines.name)

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    ticks24h: Number(r.ticks ?? 0),
    failedTicks24h: Number(r.failed ?? 0),
    events24h: Number(r.events ?? 0),
    newSignatures24h: Number(r.newSignatures ?? 0),
    lastTickAt: r.lastTick ? new Date(r.lastTick.at).toISOString() : null,
    lastError: r.lastTick?.error ?? null
  }))
}
