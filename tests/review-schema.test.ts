import { describe, expect, it } from 'vitest'
import { parseAnyPipelineYaml, parsePipelineYaml } from '../src/main/pipelines/schema'

const REVIEW = `version: 1
kind: review
name: checkout-weekly
schedule: "0 8 * * MON"
source:
  connection: datadog-us1
  dashboard: abc-def-ghi
  envs: [prod, stage]
review:
  prompt: Weekly release-readiness review of checkout.
  max_budget_usd: 10
access:
  repos: [checkout]
  mcp: [datadog]
`

const LOG = `version: 1
name: orders-errors
source:
  connection: datadog-us1
  query: "service:orders-api status:error"
`

describe('parseAnyPipelineYaml', () => {
  it('reads a review pipeline with its defaults', () => {
    const r = parseAnyPipelineYaml(REVIEW)
    expect(r.ok && r.kind).toBe('review')
    if (!r.ok || r.kind !== 'review') return
    expect(r.review).toMatchObject({
      kind: 'review',
      name: 'checkout-weekly',
      schedule: '0 8 * * MON',
      window: { initialMs: 7 * 86_400_000, maxMs: 14 * 86_400_000 },
      source: { connection: 'datadog-us1', dashboard: 'abc-def-ghi', envs: ['prod', 'stage'], envVariable: 'env' },
      precheck: { mode: 'changes_only', thresholds: { relative: 0.5, absolute: 10 }, metrics: [] },
      review: { prompt: 'Weekly release-readiness review of checkout.', maxBudgetUsd: 10, subagents: false, userHooks: false, skills: [] },
      access: { repos: ['checkout'], mcp: ['datadog'], profiles: [], tools: [] },
      limits: { maxFindingsPerRun: 30 }
    })
  })

  it('still reads log pipelines, with or without kind: log', () => {
    const plain = parseAnyPipelineYaml(LOG)
    const explicit = parseAnyPipelineYaml(LOG.replace('version: 1\n', 'version: 1\nkind: log\n'))
    expect(plain.ok && plain.kind).toBe('log')
    expect(explicit.ok && explicit.kind).toBe('log')
  })

  it('refuses log-only blocks in a review pipeline', () => {
    const r = parseAnyPipelineYaml(REVIEW + 'investigation:\n  prompt: x\ndedup:\n  fields: [service]\n')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.map((e) => e.path)).toEqual(expect.arrayContaining(['investigation', 'dedup']))
  })

  it('needs a budget, because a review can be expensive', () => {
    const r = parseAnyPipelineYaml(REVIEW.replace('  max_budget_usd: 10\n', ''))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toContainEqual(expect.objectContaining({ path: 'review.max_budget_usd' }))
  })

  it('explains a bad schedule', () => {
    const r = parseAnyPipelineYaml(REVIEW.replace('"0 8 * * MON"', '"8am mondays"'))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toContainEqual({ path: 'schedule', message: expect.stringMatching(/five fields/) })
  })

  it('needs a dashboard or pre-check metrics to compare between runs', () => {
    const r = parseAnyPipelineYaml(REVIEW.replace('  dashboard: abc-def-ghi\n', ''))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toContainEqual(expect.objectContaining({ path: 'source.dashboard' }))
  })

  it('accepts a review without a dashboard when the pre-check always reviews', () => {
    const r = parseAnyPipelineYaml(REVIEW.replace('  dashboard: abc-def-ghi\n', '') + 'precheck:\n  mode: always_review\n')
    expect(r.ok).toBe(true)
  })
})

describe('parsePipelineYaml', () => {
  it('points a review pipeline to the review parser', () => {
    const r = parsePipelineYaml(REVIEW)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toEqual([{ path: 'kind', message: expect.stringMatching(/review pipeline/) }])
  })
})
