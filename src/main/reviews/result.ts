import { z } from 'zod'
import { FINDING_CHANGES, FINDING_SEVERITIES, type CheckedFinding, type Finding, type ReviewResult } from '@shared/reviews'

const nullableString = z.string().nullable()

const findingSchema = z.object({
  id: z.string().min(1).describe('Stable kebab-case slug of the mechanism, not of the symptom. Reuse the id of a known finding.'),
  title: z.string(),
  status: z.enum(['proven', 'suspected']),
  change: z.enum(FINDING_CHANGES).describe('Compared with the last review'),
  severity: z.enum(FINDING_SEVERITIES),
  envs: z.array(z.string()),
  evidence: z.object({
    samples: z.array(
      z.object({
        ts: z.string(),
        env: z.string(),
        attributes: z.record(z.string(), z.string()),
        message: z.string(),
        trace_id: nullableString,
        link: nullableString
      })
    ),
    not_expected: nullableString.describe('Why this is not an expected failure, or null'),
    mechanism: z.object({ repo: z.string(), path: z.string(), line: z.number().int(), sha: z.string() }).nullable(),
    divergence: nullableString.describe('Proof that two paths disagree for the same input, or null'),
    blast_radius: z
      .object({ calls: z.number().nullable(), tenants: z.number().nullable(), envs: z.array(z.string()), prod_exposed: z.boolean().nullable() })
      .nullable(),
    build: z.object({ sample_versions: z.array(z.string()), fix_version: nullableString, fix_deployed: z.boolean().nullable() }).nullable()
  }),
  recheck: z.object({
    type: z.enum(['logs', 'metric']),
    query: z.string().min(1).describe('Datadog log query or metric query that detects this finding in a window'),
    live_above: z.number().nullable().describe('Live when the count or metric is above this; null means 0')
  }),
  ticket: z.object({
    action: z.enum(['draft', 'comment', 'linked', 'none']),
    key: nullableString,
    draft_markdown: nullableString
  })
})

/** The object a review must end with (ADR 0011). Passed to `--json-schema`. */
const reviewResultSchema = z.object({
  verdict: z.string().describe('One paragraph: closer to the goal than the last review?'),
  builds: z.record(z.string(), z.string()).describe('Build seen per environment'),
  findings: z.array(findingSchema),
  ruled_out: z.array(z.object({ title: z.string(), reason: z.string() })),
  proposed_noise: z.array(z.object({ attribute: z.string(), value: z.string(), reason: z.string() })),
  gates: z.array(z.object({ what: z.string(), status: z.enum(['open', 'closed']) })),
  skipped: z.array(z.object({ area: z.string(), reason: z.string() })),
  broken_queries: z.array(z.object({ where: z.string(), query: z.string(), error: z.string() })),
  attachments: z.array(z.object({ name: z.string(), content: z.string() })).describe('Files for the review folder, such as dry-run repair scripts'),
  report_markdown: z.string().describe('The full report, in plain language')
})

const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(reviewResultSchema)
export const REVIEW_JSON_SCHEMA: object = jsonSchema

const SEVERITY_ORDER = { blocker: 0, should_fix: 1, minor: 2 } as const

/** Lowercase letters, numbers and dashes, at most 63 characters, like pipeline names. */
export function findingSlug(id: string): string {
  const slug = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '')
  return slug.length >= 2 ? slug : `finding-${slug || 'x'}`
}

/** Evidence items a proven finding must carry. Each missing one lowers it to suspected. */
export function missingEvidence(f: Finding): string[] {
  const e = f.evidence
  return [
    ...(e.samples.length === 0 ? ['samples'] : []),
    ...(!e.notExpected?.trim() ? ['not expected'] : []),
    ...(!e.mechanism && !e.divergence?.trim() ? ['mechanism or divergence'] : []),
    ...(!e.blastRadius ? ['blast radius'] : []),
    ...(!e.build ? ['build check'] : [])
  ]
}

function toFinding(f: z.infer<typeof findingSchema>): Finding {
  const e = f.evidence
  return {
    id: findingSlug(f.id),
    title: f.title,
    status: f.status,
    change: f.change,
    severity: f.severity,
    envs: f.envs,
    evidence: {
      samples: e.samples.map((s) => ({ ts: s.ts, env: s.env, attributes: s.attributes, message: s.message, traceId: s.trace_id, link: s.link })),
      notExpected: e.not_expected,
      mechanism: e.mechanism,
      divergence: e.divergence,
      blastRadius: e.blast_radius ? { calls: e.blast_radius.calls, tenants: e.blast_radius.tenants, envs: e.blast_radius.envs, prodExposed: e.blast_radius.prod_exposed } : null,
      build: e.build ? { sampleVersions: e.build.sample_versions, fixVersion: e.build.fix_version, fixDeployed: e.build.fix_deployed } : null
    },
    recheck: { type: f.recheck.type, query: f.recheck.query, ...(f.recheck.live_above !== null ? { liveAbove: f.recheck.live_above } : {}) },
    ticket: { action: f.ticket.action, key: f.ticket.key, draftMarkdown: f.ticket.draft_markdown }
  }
}

/** Applies the evidence bar: a claim of proven without all five items becomes suspected. */
export function checkFinding(f: Finding): CheckedFinding {
  if (f.status !== 'proven') return { ...f, missing: [] }
  const missing = missingEvidence(f)
  return { ...f, status: missing.length ? 'suspected' : 'proven', missing }
}

export function parseReviewResult(raw: unknown, opts: { maxFindings: number }): ReviewResult | undefined {
  const r = reviewResultSchema.safeParse(raw)
  if (!r.success) return undefined
  const v = r.data
  const findings = v.findings
    .map((f) => checkFinding(toFinding(f)))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .slice(0, opts.maxFindings)
  return {
    verdict: v.verdict,
    builds: v.builds,
    findings,
    ruledOut: v.ruled_out,
    proposedNoise: v.proposed_noise,
    gates: v.gates,
    skipped: v.skipped,
    brokenQueries: v.broken_queries,
    attachments: v.attachments,
    reportMarkdown: v.report_markdown
  }
}
