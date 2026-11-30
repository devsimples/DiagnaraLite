import { describe, expect, it } from 'vitest'
import { VERDICT_JSON_SCHEMA, parseVerdict, signatureStatusForVerdict } from '../src/main/investigations/verdict'

const verdict = (extra: object = {}) => ({
  verdict: 'bug',
  duplicate_of_signature_id: null,
  severity: 'high',
  title: 'Null order id on checkout',
  summary: 'Checkout fails when the cart is empty',
  root_cause_hypothesis: 'Missing guard in OrderService',
  confidence: 0.8,
  evidence: [{ kind: 'log', description: 'NPE in OrderService.place', link: null }],
  suggested_fix: null,
  ticket_body_markdown: '## Problem',
  ticket: { action: 'none', key: null },
  ...extra
})

describe('verdict', () => {
  it('parses the structured output into the app shape', () => {
    expect(parseVerdict(verdict())).toMatchObject({
      verdict: 'bug',
      severity: 'high',
      title: 'Null order id on checkout',
      rootCauseHypothesis: 'Missing guard in OrderService',
      confidence: 0.8,
      evidence: [{ kind: 'log', description: 'NPE in OrderService.place' }],
      ticket: { action: 'none', key: null }
    })
  })

  it('rejects output that does not follow the schema', () => {
    expect(parseVerdict({ verdict: 'maybe' })).toBeUndefined()
    expect(parseVerdict(undefined)).toBeUndefined()
  })

  it('maps each verdict to the next signature status', () => {
    expect(signatureStatusForVerdict(parseVerdict(verdict())!)).toBe('triaged')
    expect(signatureStatusForVerdict(parseVerdict(verdict({ verdict: 'inconclusive' }))!)).toBe('triaged')
    expect(signatureStatusForVerdict(parseVerdict(verdict({ verdict: 'not_a_bug' }))!)).toBe('not_a_bug')
    expect(signatureStatusForVerdict(parseVerdict(verdict({ verdict: 'duplicate' }))!)).toBe('duplicate')
    // Only link_ticket moves a signature to ticketed; the verdict alone is not proof that the ticket exists.
    expect(signatureStatusForVerdict(parseVerdict(verdict({ ticket: { action: 'created', key: 'AAA-1' } }))!)).toBe('triaged')
  })

  it('exports a JSON schema that requires the verdict fields', () => {
    expect(VERDICT_JSON_SCHEMA).toMatchObject({ type: 'object', required: expect.arrayContaining(['verdict', 'title', 'ticket']) })
  })

  it('leaves out the $schema dialect, which the Claude Code validator rejects', () => {
    expect(VERDICT_JSON_SCHEMA).not.toHaveProperty('$schema')
  })
})
