/** Scheduled reviews (ADR 0011): shapes shared by main, the MCP server and the renderer. */

export const FINDING_SEVERITIES = ['blocker', 'should_fix', 'minor'] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]

export const FINDING_CHANGES = ['new', 'worse', 'same', 'better', 'fixed'] as const
export type FindingChange = (typeof FINDING_CHANGES)[number]

export interface FindingSample {
  ts: string
  env: string
  attributes: Record<string, string>
  message: string
  traceId: string | null
  link: string | null
}

/** The five items a proven finding needs (ADR 0011, evidence bar). */
export interface FindingEvidence {
  samples: FindingSample[]
  /** Why this is not an expected failure, such as a negative test or a known noise source. */
  notExpected: string | null
  mechanism: { repo: string; path: string; line: number; sha: string } | null
  /** Proof that two paths disagree for the same input, when there is no single line to point at. */
  divergence: string | null
  blastRadius: { calls: number | null; tenants: number | null; envs: string[]; prodExposed: boolean | null } | null
  build: { sampleVersions: string[]; fixVersion: string | null; fixDeployed: boolean | null } | null
}

/** A query the pre-check runs again on the next review to tell whether a finding is still live. */
export interface FindingRecheck {
  type: 'logs' | 'metric'
  query: string
  /** Live when the count or the aggregated metric is above this. Default 0. */
  liveAbove?: number
}

export interface Finding {
  /** Stable slug of the mechanism, not of the symptom, so the next review matches it. */
  id: string
  title: string
  /** What the review claimed. Lite may lower `proven` to `suspected` (see `missing`). */
  status: 'proven' | 'suspected'
  change: FindingChange
  severity: FindingSeverity
  envs: string[]
  evidence: FindingEvidence
  recheck: FindingRecheck
  ticket: { action: 'draft' | 'comment' | 'linked' | 'none'; key: string | null; draftMarkdown: string | null }
}

/** A finding after Lite applied the evidence bar. */
export interface CheckedFinding extends Finding {
  /** Evidence items a `proven` finding lacked, which made it `suspected`. Empty when the claim stands. */
  missing: string[]
}

export interface ReviewResult {
  /** One paragraph: closer to the goal than the last review? */
  verdict: string
  /** Build seen per environment. */
  builds: Record<string, string>
  findings: CheckedFinding[]
  ruledOut: { title: string; reason: string }[]
  proposedNoise: { attribute: string; value: string; reason: string }[]
  gates: { what: string; status: 'open' | 'closed' }[]
  skipped: { area: string; reason: string }[]
  brokenQueries: { where: string; query: string; error: string }[]
  /** Files Lite writes in the review folder, such as repair scripts. */
  attachments: { name: string; content: string }[]
  reportMarkdown: string
}

/** One metric series compared with the window before it. */
export interface SeriesDiff {
  /** Widget title or pre-check metric name. */
  source: string
  query: string
  env: string | null
  /** Datadog scope of the series, like `env:prod,endpoint:/a`. */
  scope: string
  current: number
  previous: number | null
  delta: number
  /** `delta / previous`, or null when there was nothing before. */
  relative: number | null
  changed: boolean
}

/** What the pre-check learned about one open finding. */
export interface RecheckOutcome {
  findingId: string
  signatureId: string
  query: string
  value: number | null
  live: boolean | null
  error: string | null
  /** What the pre-check did to the signature: `quiet` when it went silent with a known fix, `regression` when a closed one came back. */
  action: 'quiet' | 'regression' | null
}

export interface PrecheckSnapshot {
  from: string
  to: string
  ranAt: string
  dashboardTitle: string | null
  series: SeriesDiff[]
  rechecks: RecheckOutcome[]
  brokenQueries: { where: string; query: string; error: string }[]
  /** True when Claude should look: something changed, something broke, a finding came back or it is the first review. */
  worthReviewing: boolean
  reasons: string[]
  /** Why the window has its length: first review, since the last one, or capped. Set by the reviewer. */
  windowReason?: string
}

export const REVIEW_STATUSES = ['prechecking', 'skipped_no_changes', 'reviewing', 'done', 'failed'] as const
export type ReviewStatus = (typeof REVIEW_STATUSES)[number]

export interface ReviewSummary {
  id: string
  pipelineId: string | null
  pipelineName: string | null
  runId: string | null
  status: ReviewStatus
  trigger: 'schedule' | 'manual'
  windowStart: string
  windowEnd: string
  createdAt: string
  finishedAt: string | null
  folder: string | null
  error: string | null
  precheck: PrecheckSnapshot | null
  result: ReviewResult | null
  reportMarkdown: string | null
  costUsd: number | null
}
