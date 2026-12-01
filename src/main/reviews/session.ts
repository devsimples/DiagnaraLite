import type { Catalog } from '@shared/catalog'
import type { PrecheckSnapshot } from '@shared/reviews'
import type { ClaudeSessionSpec } from '../claude/args'
import { resolveAccess } from '../access/profiles'
import { REVIEW_JSON_SCHEMA } from './result'
import type { ReviewPipeline } from './schema'

/** A finding of this pipeline, as the next review needs to know it to report deltas. */
export interface KnownFinding {
  id: string
  title: string
  status: string
  severity: string | null
  ticket: string | null
  envs: string | null
  fixVersion: string | null
  lastSeen: string
  recheck: string | null
}

export interface ReviewLaunchInput {
  review: ReviewPipeline
  catalog: Catalog
  appRoot: string
  precheck: PrecheckSnapshot
  window: { from: string; to: string; reason: string }
  known: KnownFinding[]
  dashboardUrl: string | null
}

export type ReviewLaunch = { ok: true; cwd: string; spec: Partial<ClaudeSessionSpec>; prompt: string } | { ok: false; error: string }

const MAX_SERIES_IN_PROMPT = 40
/** Claude Code's subagent tool. */
const SUBAGENT_TOOL = 'Agent'

/**
 * Flags and first message of a review session (ADR 0011). Like an investigation, everything outside `access` is
 * denied, because nobody can approve it while the review runs. The result comes back through `--json-schema`;
 * Lite writes the report and the drafts, so the session needs no write access.
 */
export function buildReviewLaunch(input: ReviewLaunchInput): ReviewLaunch {
  const { review, catalog } = input
  const repoOf = (name: string) => catalog.apps[name]?.repo
  let cwd = input.appRoot
  if (review.workspace) {
    const repo = repoOf(review.workspace)
    if (!repo) return { ok: false, error: `workspace: '${review.workspace}' is not in catalog.yaml` }
    cwd = repo
  }
  const addDirs: string[] = []
  for (const name of review.access.repos) {
    const repo = repoOf(name)
    if (!repo) return { ok: false, error: `access.repos: '${name}' is not in catalog.yaml` }
    if (repo !== cwd && !addDirs.includes(repo)) addDirs.push(repo)
  }
  const access = resolveAccess(catalog, review.access)
  if (!access.ok) return access
  const r = review.review
  const spec: Partial<ClaudeSessionSpec> = {
    ...(r.model ? { model: r.model } : {}),
    ...(r.effort ? { effort: r.effort } : {}),
    ...(r.maxTurns !== undefined ? { maxTurns: r.maxTurns } : {}),
    maxBudgetUsd: r.maxBudgetUsd,
    userHooks: r.userHooks,
    jsonSchema: REVIEW_JSON_SCHEMA,
    addDirs,
    allowedTools: [...access.allowedTools, ...(r.subagents ? [SUBAGENT_TOOL] : [])],
    permissionMode: 'manual',
    permissionPromptsNone: true
  }
  const skills = [...new Set([...access.skills, ...r.skills])]
  const allowed = [
    ...access.mcp.map((m) => `- MCP server ${m.key}: ${m.description ? `${m.description}. ` : ''}${m.tools ? `Only these tools: ${m.tools.join(', ')}` : 'every tool'}`),
    ...access.profiles.map((p) => (p.description ? `- ${p.name}: ${p.description}` : `- ${p.name}`)),
    ...(r.subagents ? ['- Subagents (the Agent tool). They get the same access as this session.'] : [])
  ]
  return { ok: true, cwd, spec, prompt: reviewPrompt(input, allowed, skills) }
}

const num = (n: number | null) => (n === null ? 'none' : String(n))

function reviewPrompt(input: ReviewLaunchInput, allowed: string[], skills: string[]): string {
  const { review, precheck: pc, window, known } = input
  const changed = pc.series.filter((s) => s.changed).slice(0, MAX_SERIES_IN_PROMPT)
  const seriesLines = changed.map((s) => `- ${s.env ? `${s.source} (${s.env})` : s.source} ${s.scope}: ${num(s.previous)} → ${s.current} (\`${s.query}\`)`)
  const brokenLines = pc.brokenQueries.map((b) => `- ${b.where}: \`${b.query}\` failed: ${b.error}`)
  const recheckOf = new Map(pc.rechecks.map((r) => [r.findingId, r]))
  const knownLines = known.map((f) => {
    const parts = [`\`${f.id}\` ${f.title}`, f.status, f.severity, f.ticket ? `ticket ${f.ticket}` : null, f.envs, f.fixVersion ? `fix ${f.fixVersion}` : null, `last seen ${f.lastSeen}`]
    const rc = recheckOf.get(f.id)
    const now = rc ? (rc.error ? `recheck failed: ${rc.error}` : `now ${num(rc.value)} (${rc.live ? 'live' : 'silent'})${rc.action ? `, Lite marked it ${rc.action}` : ''}`) : null
    return `- ${parts.filter(Boolean).join(' · ')}${now ? `; ${now}` : ''}`
  })
  return [
    review.review.prompt.trim(),
    '',
    '## Window',
    '',
    `${window.from} to ${window.to} (${window.reason}).`,
    ...(input.dashboardUrl ? [`Dashboard: ${pc.dashboardTitle ?? review.source.dashboard ?? ''} ${input.dashboardUrl}`] : []),
    ...(review.source.envs.length ? [`Environments: ${review.source.envs.join(', ')}.`] : []),
    '',
    '## What the pre-check saw',
    '',
    `Lite compared the metric queries of the dashboard with the window before this one. Why this review opened: ${pc.reasons.join('; ') || 'no reason recorded'}.`,
    '',
    ...(seriesLines.length ? ['Series that changed (previous → current):', '', ...seriesLines, ''] : ['No metric series changed beyond the thresholds.', '']),
    ...(brokenLines.length ? ['Queries that failed (report them in broken_queries if they are still broken):', '', ...brokenLines, ''] : []),
    '## Known findings of this pipeline',
    '',
    ...(knownLines.length
      ? ['Report what is new or changed since the last review. Reuse these ids for the same mechanism, and set `change` against what is listed here.', '', ...knownLines]
      : ['None yet. This is the first review: review everything and give each finding a stable id.']),
    '',
    '## Evidence bar',
    '',
    'A finding is `proven` only with all five items below. Lite lowers anything less to `suspected`.',
    '',
    '1. Real samples: timestamp, environment, attributes and message from the provider, with trace ids when it crosses services.',
    '2. Not an expected failure: why this is not test automation, a negative test or known noise.',
    '3. Mechanism: a file and line on the main branch, with its commit, or proof that two paths disagree for the same input.',
    '4. Blast radius: calls, tenants and environments in the window, and whether production is exposed.',
    '5. Build check: the versions of the samples and, when a related fix exists, whether they predate it.',
    '',
    'Something explained by tests or already fixed goes to `ruled_out` with the reason. Tenants or users you believe are automation go to `proposed_noise`; the engineer approves them.',
    '',
    ...(allowed.length ? ['## Access', '', 'These are allowed in this run:', '', ...allowed, ''] : []),
    '## How to finish',
    '',
    ...(skills.length ? [`Use these skills when they help: ${skills.join(', ')}.`] : []),
    'Work only with the folders and tools you were given. Anything else is denied and nobody can approve it during this run.',
    'Do not write files: Lite writes the report, the ticket drafts and your `attachments` to the review folder.',
    'Tickets are drafts in `ticket.draft_markdown` unless the instructions above ask for more. Use `ticket.action: linked` only for a ticket that already exists.',
    'Give each finding a `recheck` query that counts it in a window, so the next pre-check can tell whether it is still live.',
    `Report at most ${review.limits.maxFindingsPerRun} findings, the most severe first.`,
    'End with the structured result.'
  ].join('\n')
}
