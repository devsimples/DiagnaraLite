import { describe, expect, it } from 'vitest'
import { REVIEW_JSON_SCHEMA, parseReviewResult } from '../src/main/reviews/result'

/** A finding as Claude writes it, with all five evidence items. */
const finding = (over: Record<string, unknown> = {}, evidence: Record<string, unknown> = {}) => ({
  id: 'put-conversion-409',
  title: 'PUT conversion returns 409 for a valid unit',
  status: 'proven',
  change: 'new',
  severity: 'blocker',
  envs: ['prod', 'stage'],
  evidence: {
    samples: [{ ts: '2026-11-29T10:00:00Z', env: 'prod', attributes: { tenant: 'acme' }, message: '409 name in use', trace_id: 'abc', link: null }],
    not_expected: 'Not on the noise list and no negative test targets it',
    mechanism: { repo: 'checkout', path: 'src/units/Convert.java', line: 120, sha: '1a2b3c4' },
    divergence: null,
    blast_radius: { calls: 340, tenants: 12, envs: ['prod', 'stage'], prod_exposed: true },
    build: { sample_versions: ['2.10.1'], fix_version: null, fix_deployed: null },
    ...evidence
  },
  recheck: { type: 'logs', query: 'service:checkout @status:409', live_above: 0 },
  ticket: { action: 'draft', key: null, draft_markdown: 'h2. Steps' },
  ...over
})

const result = (findings: unknown[]) => ({
  verdict: 'Closer than last week.',
  builds: { prod: '2.10.1' },
  findings,
  ruled_out: [{ title: 'Postman session', reason: 'A QA engineer testing by hand' }],
  proposed_noise: [{ attribute: 'tenant', value: 'e2e-bot', reason: 'Automation user agent' }],
  gates: [{ what: 'prod >= 2.11.0 before the flag flip', status: 'open' }],
  skipped: [{ area: 'stage database', reason: 'tunnel down' }],
  broken_queries: [],
  attachments: [{ name: 'repair/acme.sql', content: 'begin; rollback;' }],
  report_markdown: '# Review'
})

describe('parseReviewResult', () => {
  it('keeps a proven finding that has all five evidence items', () => {
    const r = parseReviewResult(result([finding()]), { maxFindings: 30 })
    expect(r?.findings[0]).toMatchObject({
      id: 'put-conversion-409',
      status: 'proven',
      missing: [],
      evidence: {
        notExpected: 'Not on the noise list and no negative test targets it',
        blastRadius: { calls: 340, tenants: 12, envs: ['prod', 'stage'], prodExposed: true },
        build: { sampleVersions: ['2.10.1'], fixVersion: null, fixDeployed: null }
      },
      recheck: { type: 'logs', query: 'service:checkout @status:409', liveAbove: 0 },
      ticket: { action: 'draft', key: null, draftMarkdown: 'h2. Steps' }
    })
    expect(r).toMatchObject({
      verdict: 'Closer than last week.',
      ruledOut: [{ title: 'Postman session', reason: 'A QA engineer testing by hand' }],
      proposedNoise: [{ attribute: 'tenant', value: 'e2e-bot', reason: 'Automation user agent' }],
      attachments: [{ name: 'repair/acme.sql', content: 'begin; rollback;' }],
      reportMarkdown: '# Review'
    })
  })

  it('lowers a proven finding to suspected and names what it lacks', () => {
    const r = parseReviewResult(result([finding({}, { samples: [], mechanism: null, divergence: null, build: null })]), { maxFindings: 30 })
    expect(r?.findings[0]).toMatchObject({ status: 'suspected', missing: ['samples', 'mechanism or divergence', 'build check'] })
  })

  it('accepts a divergence in place of a code location', () => {
    const r = parseReviewResult(result([finding({}, { mechanism: null, divergence: 'Legacy answers 200 for the same body' })]), { maxFindings: 30 })
    expect(r?.findings[0]).toMatchObject({ status: 'proven', missing: [] })
  })

  it('makes finding ids safe slugs', () => {
    const r = parseReviewResult(result([finding({ id: 'PUT Conversion / 409!' })]), { maxFindings: 30 })
    expect(r?.findings[0]?.id).toBe('put-conversion-409')
  })

  it('keeps at most the pipeline limit, blockers first', () => {
    const r = parseReviewResult(result([finding({ id: 'minor-a', severity: 'minor' }), finding({ id: 'blocker-b', severity: 'blocker' }), finding({ id: 'fix-c', severity: 'should_fix' })]), { maxFindings: 2 })
    expect(r?.findings.map((f) => f.id)).toEqual(['blocker-b', 'fix-c'])
  })

  it('returns undefined for output that does not follow the schema', () => {
    expect(parseReviewResult({ verdict: 'x' }, { maxFindings: 30 })).toBeUndefined()
  })

  it('gives Claude Code a JSON schema without the 2020-12 dialect', () => {
    expect(REVIEW_JSON_SCHEMA).not.toHaveProperty('$schema')
    expect(REVIEW_JSON_SCHEMA).toMatchObject({ type: 'object', required: expect.arrayContaining(['findings', 'report_markdown']) })
  })
})
