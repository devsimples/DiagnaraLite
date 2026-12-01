import { describe, expect, it } from 'vitest'
import type { Catalog } from '@shared/catalog'
import type { PrecheckSnapshot } from '@shared/reviews'
import { parseAnyPipelineYaml } from '../src/main/pipelines/schema'
import { buildReviewLaunch, type KnownFinding } from '../src/main/reviews/session'
import type { ReviewPipeline } from '../src/main/reviews/schema'

const catalog: Catalog = {
  apps: { checkout: { repo: '/dev/checkout' }, payments: { repo: '/dev/payments' } },
  databases: {},
  ticketing: {},
  mcpServers: { datadog: { names: ['datadog'], description: 'Logs and metrics' } },
  profiles: {},
  logSources: {}
}

function review(extra = ''): ReviewPipeline {
  const r = parseAnyPipelineYaml(`version: 1
kind: review
name: checkout-weekly
workspace: checkout
schedule: "0 8 * * MON"
source:
  connection: datadog-us1
  dashboard: abc
review:
  prompt: Weekly release-readiness review of checkout.
  model: opus
  effort: high
  max_turns: 200
  max_budget_usd: 20
${extra}
access:
  repos: [checkout, payments]
  mcp: [datadog]
limits:
  max_findings_per_run: 12
`)
  if (!r.ok || r.kind !== 'review') throw new Error(JSON.stringify(r))
  return r.review
}

const precheck: PrecheckSnapshot = {
  from: '2026-11-23T08:00:00.000Z',
  to: '2026-11-30T08:00:00.000Z',
  ranAt: '2026-11-30T08:00:05.000Z',
  dashboardTitle: 'Checkout health',
  series: [
    { source: 'Errors', query: 'sum:checkout.errors{env:prod}.as_count()', env: 'prod', scope: 'env:prod', current: 100, previous: 20, delta: 80, relative: 4, changed: true },
    { source: 'Errors', query: 'sum:checkout.errors{env:stage}.as_count()', env: 'stage', scope: 'env:stage', current: 5, previous: 5, delta: 0, relative: 0, changed: false }
  ],
  rechecks: [{ findingId: 'put-409', signatureId: 's1', query: 'service:checkout @status:409', value: 12, live: true, error: null, action: null }],
  brokenQueries: [{ where: 'Latency (prod)', query: 'p95:bad{', error: 'Datadog answered 400' }],
  worthReviewing: true,
  reasons: ['1 metric series changed']
}

const known: KnownFinding[] = [
  { id: 'put-409', title: 'PUT returns 409', status: 'triaged', severity: 'critical', ticket: 'SHOP-12', envs: 'prod', fixVersion: '2.2.0', lastSeen: '2026-11-29T10:00:00.000Z', recheck: 'service:checkout @status:409' }
]

const build = (r = review()) =>
  buildReviewLaunch({ review: r, catalog, appRoot: '/app', precheck, window: { from: precheck.from, to: precheck.to, reason: 'since the last review' }, known, dashboardUrl: 'https://app.datadoghq.com/dashboard/abc' })

describe('buildReviewLaunch', () => {
  it('runs in the workspace with the repos, the budget and the structured result', () => {
    const launch = build()
    expect(launch.ok).toBe(true)
    if (!launch.ok) return
    expect(launch.cwd).toBe('/dev/checkout')
    expect(launch.spec).toMatchObject({
      model: 'opus',
      effort: 'high',
      maxTurns: 200,
      maxBudgetUsd: 20,
      addDirs: ['/dev/payments'],
      permissionMode: 'manual',
      permissionPromptsNone: true,
      jsonSchema: expect.objectContaining({ type: 'object' })
    })
    expect(launch.spec.allowedTools).toContain('mcp__datadog__*')
    expect(launch.spec.allowedTools).not.toContain('Agent')
  })

  it('allows subagents only when the pipeline asks for them', () => {
    const launch = build(review('  subagents: true'))
    expect(launch.ok && launch.spec.allowedTools).toContain('Agent')
  })

  it('tells Claude the window, what the pre-check saw, the known findings and the evidence bar', () => {
    const launch = build()
    if (!launch.ok) throw new Error(launch.error)
    const p = launch.prompt
    expect(p).toContain('Weekly release-readiness review of checkout.')
    expect(p).toContain('2026-11-23T08:00:00.000Z to 2026-11-30T08:00:00.000Z (since the last review)')
    expect(p).toContain('https://app.datadoghq.com/dashboard/abc')
    expect(p).toContain('Errors (prod) env:prod: 20 → 100')
    expect(p).not.toContain('Errors (stage)')
    expect(p).toContain('Latency (prod): `p95:bad{` failed: Datadog answered 400')
    expect(p).toContain('`put-409` PUT returns 409 · triaged · critical · ticket SHOP-12 · prod · fix 2.2.0')
    expect(p).toContain('now 12 (live)')
    expect(p).toMatch(/Real samples/)
    expect(p).toMatch(/at most 12 findings/)
  })

  it('refuses a workspace missing from the catalog', () => {
    const launch = buildReviewLaunch({
      review: { ...review(), workspace: 'nowhere' },
      catalog,
      appRoot: '/app',
      precheck,
      window: { from: precheck.from, to: precheck.to, reason: 'x' },
      known: [],
      dashboardUrl: null
    })
    expect(launch).toEqual({ ok: false, error: "workspace: 'nowhere' is not in catalog.yaml" })
  })
})
