import type { FindingRecheck, PrecheckSnapshot, RecheckOutcome, SeriesDiff } from '@shared/reviews'
import type { SignatureStatus } from '@shared/signals'
import { SourceError } from '../sources/errors'
import type { DashboardDefinition, MetricSeries } from '../sources/datadog/metrics'
import { applyTemplateVariables, extractMetricQueries, templateValues } from './dashboard'
import type { ReviewPipeline } from './schema'

/** What the pre-check reads from the provider. Plain REST, never Claude (ADR 0011). */
export interface PrecheckApi {
  dashboard(id: string): Promise<DashboardDefinition>
  queryMetrics(query: string, from: Date, to: Date): Promise<MetricSeries[]>
  countLogs(query: string, from: Date, to: Date): Promise<number>
}

/** A finding the pre-check checks again: open ones, and closed ones that could come back. */
export interface OpenFinding {
  signatureId: string
  findingId: string
  status: SignatureStatus
  fixVersion: string | null
  recheck: FindingRecheck
}

export interface PrecheckInput {
  review: ReviewPipeline
  api: PrecheckApi
  from: Date
  to: Date
  now: Date
  findings: OpenFinding[]
  firstReview: boolean
}

/** Closed by the review or the engineer as fixed: a live query reopens them. */
const REOPENABLE: SignatureStatus[] = ['resolved', 'quiet']
/** Problems with the key or the provider: every other query would fail the same way. */
const FATAL = new Set(['invalid_keys', 'missing_permission', 'unreachable', 'rate_limited', 'sign_in_needed', 'missing_keys'])
const CONCURRENCY = 4

const isFatal = (error: unknown) => error instanceof SourceError && FATAL.has(error.state)
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Counts add up over the window; anything else (averages, percentiles, gauges) is averaged. */
function aggregate(query: string, points: number[]): number {
  if (!points.length) return 0
  const sum = points.reduce((a, b) => a + b, 0)
  return /\.as_count\(\)|^\s*sum:/.test(query) ? sum : sum / points.length
}

const round = (n: number) => Math.round(n * 1e6) / 1e6

async function pool<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T
      await work(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker))
}

/**
 * Compares every metric query with the window before it, per environment, and checks the open findings again.
 * Decides whether a Claude review is worth opening. Writes nothing.
 */
export async function runPrecheck(input: PrecheckInput): Promise<PrecheckSnapshot> {
  const { review, api, from, to } = input
  const previousFrom = new Date(from.getTime() - (to.getTime() - from.getTime()))
  const dashboard = review.source.dashboard ? await api.dashboard(review.source.dashboard) : {}
  const queries = [...extractMetricQueries(dashboard), ...review.precheck.metrics.map((m) => ({ source: m.name, query: m.query }))]
  const envs: (string | null)[] = review.source.envs.length ? review.source.envs : [null]

  const jobs = queries.flatMap((q, qi) => envs.map((env, ei) => ({ ...q, env, order: qi * envs.length + ei })))
  const results = new Map<number, SeriesDiff[]>()
  const brokenQueries: PrecheckSnapshot['brokenQueries'] = []
  let fatal: unknown
  await pool(jobs, async (job) => {
    if (fatal) return
    const query = applyTemplateVariables(job.query, templateValues(dashboard, review.source.envVariable, job.env))
    try {
      const [current, previous] = [await api.queryMetrics(query, from, to), await api.queryMetrics(query, previousFrom, from)]
      results.set(job.order, diff(job.source, query, job.env, current, previous, review.precheck.thresholds))
    } catch (error) {
      if (isFatal(error)) fatal = error
      else brokenQueries.push({ where: job.env ? `${job.source} (${job.env})` : job.source, query, error: messageOf(error) })
    }
  })
  if (fatal) throw fatal
  const series = [...results.entries()].sort(([a], [b]) => a - b).flatMap(([, s]) => s)

  const rechecks: RecheckOutcome[] = []
  for (const f of input.findings) rechecks.push(await recheck(api, f, from, to, brokenQueries))

  const changed = series.filter((s) => s.changed).length
  const reopened = rechecks.filter((r) => r.action === 'regression').length
  const reasons = [
    ...(review.precheck.mode === 'always_review' ? ['precheck.mode is always_review'] : []),
    ...(input.firstReview ? ['first review of this pipeline'] : []),
    ...(changed ? [`${changed} metric series changed`] : []),
    ...(brokenQueries.length ? [`${brokenQueries.length} queries failed`] : []),
    ...(reopened ? [`${reopened} closed finding${reopened === 1 ? '' : 's'} came back`] : [])
  ]
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    ranAt: input.now.toISOString(),
    dashboardTitle: typeof dashboard.title === 'string' ? dashboard.title : null,
    series,
    rechecks,
    brokenQueries,
    worthReviewing: reasons.length > 0,
    reasons
  }
}

function diff(
  source: string,
  query: string,
  env: string | null,
  current: MetricSeries[],
  previous: MetricSeries[],
  t: { relative: number; absolute: number }
): SeriesDiff[] {
  const before = new Map(previous.map((s) => [s.scope, aggregate(query, s.points)]))
  const now = new Map(current.map((s) => [s.scope, aggregate(query, s.points)]))
  const scopes = [...new Set([...now.keys(), ...before.keys()])]
  return scopes.map((scope) => {
    const cur = round(now.get(scope) ?? 0)
    const prev = before.has(scope) ? round(before.get(scope) as number) : null
    const delta = round(cur - (prev ?? 0))
    const relative = prev ? round(delta / Math.abs(prev)) : null
    const changed = Math.abs(delta) >= t.absolute && (relative === null ? cur >= t.absolute : Math.abs(relative) >= t.relative)
    return { source, query, env, scope, current: cur, previous: prev, delta, relative, changed }
  })
}

async function recheck(api: PrecheckApi, f: OpenFinding, from: Date, to: Date, broken: PrecheckSnapshot['brokenQueries']): Promise<RecheckOutcome> {
  const base = { findingId: f.findingId, signatureId: f.signatureId, query: f.recheck.query }
  try {
    const value =
      f.recheck.type === 'logs'
        ? await api.countLogs(f.recheck.query, from, to)
        : round((await api.queryMetrics(f.recheck.query, from, to)).reduce((sum, s) => sum + aggregate(f.recheck.query, s.points), 0))
    const live = value > (f.recheck.liveAbove ?? 0)
    const action = REOPENABLE.includes(f.status) ? (live ? 'regression' : null) : !live && f.fixVersion ? 'quiet' : null
    return { ...base, value, live, error: null, action }
  } catch (error) {
    if (isFatal(error)) throw error
    broken.push({ where: `finding ${f.findingId}`, query: f.recheck.query, error: messageOf(error) })
    return { ...base, value: null, live: null, error: messageOf(error), action: null }
  }
}
