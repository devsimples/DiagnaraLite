import { z } from 'zod'
import type { SignatureStatus } from '@shared/signals'
import type { Verdict } from '@shared/verdict'

const nullableString = z.string().nullable()

/** The object Claude must return, as written in spec section 7. Passed to `--json-schema`. */
const verdictSchema = z.object({
  verdict: z.enum(['bug', 'not_a_bug', 'duplicate', 'inconclusive']),
  duplicate_of_signature_id: nullableString.describe('Signature id when the verdict is duplicate, otherwise null'),
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  title: z.string().describe('Short ticket title'),
  summary: z.string().describe('What happens and what the impact is'),
  root_cause_hypothesis: z.string(),
  confidence: z.number().min(0).max(1),
  evidence: z.array(
    z.object({
      kind: z.enum(['log', 'trace', 'code', 'query', 'metric']),
      description: z.string(),
      link: nullableString
    })
  ),
  suggested_fix: nullableString,
  ticket_body_markdown: z.string().describe('Ticket body ready for Jira'),
  ticket: z.object({
    action: z.enum(['created', 'commented', 'none']),
    key: nullableString.describe('Jira key such as AAA-123, or null')
  })
})

// Claude Code validates --json-schema with a validator that does not know the 2020-12 meta-schema Zod points to.
const { $schema: _dialect, ...verdictJsonSchema } = z.toJSONSchema(verdictSchema)
export const VERDICT_JSON_SCHEMA: object = verdictJsonSchema

export function parseVerdict(raw: unknown): Verdict | undefined {
  const r = verdictSchema.safeParse(raw)
  if (!r.success) return undefined
  const v = r.data
  return {
    verdict: v.verdict,
    duplicateOfSignatureId: v.duplicate_of_signature_id,
    severity: v.severity,
    title: v.title,
    summary: v.summary,
    rootCauseHypothesis: v.root_cause_hypothesis,
    confidence: v.confidence,
    evidence: v.evidence,
    suggestedFix: v.suggested_fix,
    ticketBodyMarkdown: v.ticket_body_markdown,
    ticket: v.ticket
  }
}

/** Signature lifecycle after a verdict (spec section 6.1). Only `link_ticket` moves a signature to `ticketed`. */
export function signatureStatusForVerdict(v: Verdict): SignatureStatus {
  if (v.verdict === 'not_a_bug') return 'not_a_bug'
  if (v.verdict === 'duplicate') return 'duplicate'
  return 'triaged'
}
