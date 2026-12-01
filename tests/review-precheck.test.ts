import { describe, expect, it } from 'vitest'
import { parseAnyPipelineYaml } from '../src/main/pipelines/schema'
import { runPrecheck, type PrecheckApi, type OpenFinding } from '../src/main/reviews/precheck'
import type { ReviewPipeline } from '../src/main/reviews/schema'
import { SourceError } from '../src/main/sources/errors'

const FROM = new Date('2026-11-23T08:00:00Z')
const TO = new Date('2026-11-30T08:00:00Z')

function review(extra = ''): ReviewPipeline {
  const r = parseAnyPipelineYaml(`version: 1
kind: review
name: checkout-weekly
schedule: "0 8 * * MON"
source:
  connection: datadog-us1
  dashboard: abc
  envs: [prod, stage]
review:
  prompt: Review checkout.
  max_budget_usd: 5
${extra}`)
  if (!r.ok || r.kind !== 'review') throw new Error(JSON.stringify(r))
  return r.review
}

const DASHBOARD = {
  title: 'Checkout health',
  template_variables: [{ name: 'env', prefix: 'env', default: 'prod' }],
  widgets: [{ definition: { title: 'Errors', requests: [{ q: 'sum:checkout.errors{$env}.as_count()' }] } }]
}

/** Values per `<query>|<window start>`: the current window starts at FROM, the previous one a week earlier. */
function fakeApi(values: Record<string, number[]>, opts: { failing?: Record<string, SourceError>; logCounts?: Record<string, number> } = {}): PrecheckApi & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    dashboard: async () => DASHBOARD,
    queryMetrics: async (query, from) => {
      calls.push(`${query}|${from.toISOString()}`)
      const failure = opts.failing?.[query]
      if (failure) throw failure
      const points = values[`${query}|${from.toISOString()}`]
      return points ? [{ scope: query.includes('env:prod') ? 'env:prod' : 'env:stage', points }] : []
    },
    countLogs: async (query) => opts.logCounts?.[query] ?? 0
  }
}

const PREV = new Date(FROM.getTime() - (TO.getTime() - FROM.getTime())).toISOString()
const CUR = FROM.toISOString()
const PROD = 'sum:checkout.errors{env:prod}.as_count()'
const STAGE = 'sum:checkout.errors{env:stage}.as_count()'

describe('runPrecheck', () => {
  it('compares each dashboard query per environment with the window before and flags the big changes', async () => {
    const api = fakeApi({ [`${PROD}|${PREV}`]: [10, 10], [`${PROD}|${CUR}`]: [40, 60], [`${STAGE}|${PREV}`]: [100], [`${STAGE}|${CUR}`]: [104] })
    const snap = await runPrecheck({ review: review(), api, from: FROM, to: TO, now: TO, findings: [], firstReview: false })
    expect(snap.dashboardTitle).toBe('Checkout health')
    expect(snap.series).toEqual([
      { source: 'Errors', query: PROD, env: 'prod', scope: 'env:prod', current: 100, previous: 20, delta: 80, relative: 4, changed: true },
      { source: 'Errors', query: STAGE, env: 'stage', scope: 'env:stage', current: 104, previous: 100, delta: 4, relative: 0.04, changed: false }
    ])
    expect(snap.worthReviewing).toBe(true)
    expect(snap.reasons).toEqual(['1 metric series changed'])
  })

  it('averages queries that are not counts', async () => {
    const q = 'p95:checkout.duration{env:prod}'
    const api = fakeApi({ [`${q}|${PREV}`]: [100, 300], [`${q}|${CUR}`]: [200, 200] })
    const snap = await runPrecheck({
      review: review('precheck:\n  metrics:\n    - name: p95\n      query: "p95:checkout.duration{$env}"\n'),
      api: { ...api, dashboard: async () => ({}) },
      from: FROM,
      to: TO,
      now: TO,
      findings: [],
      firstReview: false
    })
    expect(snap.series.find((s) => s.env === 'prod')).toMatchObject({ source: 'p95', current: 200, previous: 200, changed: false })
  })

  it('opens no review when nothing changed after the first one, but always opens the first', async () => {
    const api = fakeApi({ [`${PROD}|${PREV}`]: [10], [`${PROD}|${CUR}`]: [11] })
    const later = await runPrecheck({ review: review(), api, from: FROM, to: TO, now: TO, findings: [], firstReview: false })
    expect(later.worthReviewing).toBe(false)
    const first = await runPrecheck({ review: review(), api, from: FROM, to: TO, now: TO, findings: [], firstReview: true })
    expect(first).toMatchObject({ worthReviewing: true, reasons: ['first review of this pipeline'] })
  })

  it('always opens the review in always_review mode', async () => {
    const snap = await runPrecheck({ review: review('precheck:\n  mode: always_review\n'), api: fakeApi({}), from: FROM, to: TO, now: TO, findings: [], firstReview: false })
    expect(snap).toMatchObject({ worthReviewing: true, reasons: ['precheck.mode is always_review'] })
  })

  it('records a query Datadog rejects and carries on with the others', async () => {
    const api = fakeApi({ [`${STAGE}|${CUR}`]: [5] }, { failing: { [PROD]: new SourceError('error', 'Datadog answered 400 to the metric query: bad') } })
    const snap = await runPrecheck({ review: review(), api, from: FROM, to: TO, now: TO, findings: [], firstReview: false })
    expect(snap.brokenQueries).toEqual([{ where: 'Errors (prod)', query: PROD, error: 'Datadog answered 400 to the metric query: bad' }])
    expect(snap.series.map((s) => s.env)).toEqual(['stage'])
    expect(snap.worthReviewing).toBe(true)
  })

  it('stops on a refused key, since every other query would fail the same way', async () => {
    const api = fakeApi({}, { failing: { [PROD]: new SourceError('missing_permission', 'Give the application key the timeseries_query scope.') } })
    await expect(runPrecheck({ review: review(), api, from: FROM, to: TO, now: TO, findings: [], firstReview: false })).rejects.toThrow(/timeseries_query/)
  })

  it('quiets a finding with a known fix whose query went silent, and reopens a closed one that came back', async () => {
    const findings: OpenFinding[] = [
      { signatureId: 's1', findingId: 'fixed-one', status: 'triaged', fixVersion: '2.1.0', recheck: { type: 'logs', query: 'service:checkout @code:E1' } },
      { signatureId: 's2', findingId: 'back-again', status: 'resolved', fixVersion: null, recheck: { type: 'logs', query: 'service:checkout @code:E2' } },
      { signatureId: 's3', findingId: 'still-here', status: 'new', fixVersion: null, recheck: { type: 'logs', query: 'service:checkout @code:E3', liveAbove: 5 } }
    ]
    const api = fakeApi({ [`${PROD}|${PREV}`]: [1], [`${PROD}|${CUR}`]: [1] }, { logCounts: { 'service:checkout @code:E2': 3, 'service:checkout @code:E3': 4 } })
    const snap = await runPrecheck({ review: review(), api, from: FROM, to: TO, now: TO, findings, firstReview: false })
    expect(snap.rechecks).toEqual([
      { findingId: 'fixed-one', signatureId: 's1', query: 'service:checkout @code:E1', value: 0, live: false, error: null, action: 'quiet' },
      { findingId: 'back-again', signatureId: 's2', query: 'service:checkout @code:E2', value: 3, live: true, error: null, action: 'regression' },
      { findingId: 'still-here', signatureId: 's3', query: 'service:checkout @code:E3', value: 4, live: false, error: null, action: null }
    ])
    expect(snap.reasons).toEqual(['1 closed finding came back'])
    expect(snap.worthReviewing).toBe(true)
  })
})
