import type { Catalog } from '@shared/catalog'
import type { ValidationError } from '../pipelines/common-schema'
import type { PipelineDescription } from '../pipelines/describe'
import { resolveAccess } from '../access/profiles'
import type { ReviewPipeline } from './schema'

const DAY = 86_400_000
const list = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
const days = (ms: number) => `${Math.round((ms / DAY) * 10) / 10} days`

/** The pre-check reads the provider API with the log source keys, so only a Datadog source with keys works. */
export function checkReviewSource(review: ReviewPipeline, catalog: Catalog): ValidationError[] {
  const name = review.source.connection
  const entry = catalog.logSources[name]
  if (!entry) return [{ path: 'source.connection', message: `'${name}' is not a log source of catalog.yaml; add it in Settings > Log sources` }]
  if (entry.provider !== 'datadog') return [{ path: 'source.connection', message: `reviews read dashboards and metrics from Datadog; '${name}' is ${entry.provider}` }]
  if (entry.auth === 'mcp_oauth') {
    return [{ path: 'source.connection', message: `'${name}' signs in through the MCP server; the review pre-check needs a Datadog log source with keys` }]
  }
  return []
}

/** What a review pipeline does and may do, one plain sentence each, for the review card of the chat. */
export function describeReview(review: ReviewPipeline, catalog: Catalog, nextRunAt: string | null): PipelineDescription {
  const problems = checkReviewSource(review, catalog).map((e) => e.message)
  const r = review.review
  const lines = [
    `Runs a review on the schedule "${review.schedule}" (machine time)${nextRunAt ? `, next on ${new Date(nextRunAt).toLocaleString()}` : ''}, or when you click Run now.`,
    review.source.dashboard
      ? `Compares the metric widgets of the Datadog dashboard ${review.source.dashboard} with the window before${review.source.envs.length ? `, separately for ${list(review.source.envs)}` : ''}.`
      : 'Has no dashboard: the pre-check only checks the extra metrics and the known findings.',
    ...(review.precheck.metrics.length ? [`Also compares ${review.precheck.metrics.length} metric quer${review.precheck.metrics.length === 1 ? 'y' : 'ies'} of its own.`] : []),
    review.precheck.mode === 'always_review'
      ? 'Opens a Claude session on every run.'
      : `Opens a Claude session only when a series moves at least ${Math.round(review.precheck.thresholds.relative * 100)}% and ${review.precheck.thresholds.absolute} units, a query breaks, a closed finding comes back, or on the first run.`,
    `Each review covers the time since the last one (first one: ${days(review.window.initialMs)}, at most ${days(review.window.maxMs)}).`,
    `Spends at most $${r.maxBudgetUsd} per review${r.model ? ` with ${r.model}` : ''}${r.subagents ? ', and may split the work with subagents' : ''}.`,
    `Reports at most ${review.limits.maxFindingsPerRun} findings; each one becomes a card on the board and is matched again on the next review.`
  ]
  const repos = [...new Set([...(review.workspace ? [review.workspace] : []), ...review.access.repos])]
  for (const name of repos) if (!catalog.apps[name]) problems.push(`'${name}' is not an app of catalog.yaml`)
  if (repos.length) lines.push(`May read ${list(repos)}.`)
  const access = resolveAccess(catalog, review.access)
  if (!access.ok) problems.push(access.error)
  else if (access.mcp.length) lines.push(`May use the MCP server${access.mcp.length === 1 ? '' : 's'} ${list(access.mcp.map((m) => m.key))}.`)
  return { lines, problems }
}
