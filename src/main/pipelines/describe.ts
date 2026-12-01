import type { Catalog } from '@shared/catalog'
import type { LogSourceEntry } from '@shared/log-sources'
import { resolveAccess } from '../access/profiles'
import type { Pipeline } from './schema'
import { checkPipelineSource } from './source-check'

export interface PipelineDescription {
  /** What the pipeline does and may do, one plain sentence each, for the review card (story 004). */
  lines: string[]
  /** What stops it from being activated or investigated. */
  problems: string[]
}

const SANDBOX_JIRA = 'sandbox-jira'

export function formatInterval(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`
  if (ms % 60_000 === 0) return `${ms / 60_000} min`
  return `${Math.round(ms / 1000)} s`
}

/** `a`, `a and b`, `a, b and c`. */
const list = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

function sourceLabel(entry: LogSourceEntry, p: Pipeline): string {
  if (entry.provider === 'newrelic') return `New Relic ${entry.region}, ${p.source.eventType ?? 'Log'} events`
  if (entry.auth === 'mcp_oauth') return `Datadog, sign-in through the MCP server "${entry.mcpServer}"`
  return `Datadog ${entry.site}`
}

function sourceLine(p: Pipeline, catalog: Catalog): string {
  const every = `every ${formatInterval(p.source.intervalMs)}: ${p.source.query}`
  if (p.source.implicitMcpServer) return `Reads logs through the Datadog MCP server "${p.source.implicitMcpServer}" (old format, without Claude) ${every}`
  const entry = catalog.logSources[p.source.connection]
  return entry ? `Reads logs from ${p.source.connection} (${sourceLabel(entry, p)}, without Claude) ${every}` : `Reads logs from ${p.source.connection} ${every}`
}

function investigationLine(i: NonNullable<Pipeline['investigation']>): string {
  if (i.auto) return 'Investigates every new error on its own: each one opens a Claude session and uses your plan.'
  const limits = [
    ...(i.model ? [`model ${i.model}`] : []),
    ...(i.maxTurns ? [`up to ${i.maxTurns} turns`] : []),
    ...(i.maxBudgetUsd ? [`budget US$ ${i.maxBudgetUsd}`] : [])
  ]
  return `Investigates a new error when you click Investigate on the board${limits.length ? ` (${limits.join(', ')})` : ''}.`
}

function codeLine(p: Pipeline): string | undefined {
  const repos = p.access.repos
  if (p.workspace && repos.length) return `Works in the ${p.workspace} repository and can read the code of ${list(repos)}.`
  if (p.workspace) return `Works in the ${p.workspace} repository.`
  if (repos.length) return `Can read the code of ${list(repos)}.`
  return undefined
}

/** The review card's summary of a pipeline: where it reads, whether and how it investigates, and what it may use. */
export function describePipeline(p: Pipeline, catalog: Catalog): PipelineDescription {
  const lines = [sourceLine(p, catalog)]
  const problems = checkPipelineSource(p, catalog).map((e) => `${e.path}: ${e.message}`)
  if (p.baseline) lines.push(`Errors seen before ${p.baseline.since.slice(0, 16).replace('T', ' ')} UTC count as known and are never investigated.`)

  const i = p.investigation
  if (!i) {
    lines.push('Only watches: new errors show up on the board. No Claude session is opened.')
    return { lines, problems }
  }
  lines.push(investigationLine(i))

  const missing = [p.workspace, ...p.access.repos].filter((n): n is string => Boolean(n) && !catalog.apps[n as string])
  if (missing.length) problems.push(`Not in catalog.yaml: ${[...new Set(missing)].join(', ')}.`)
  const code = codeLine(p)
  if (code) lines.push(code)

  const access = resolveAccess(catalog, p.access)
  if (!access.ok) {
    problems.push(access.error)
    return { lines, problems }
  }
  for (const m of access.mcp) {
    if (m.key === SANDBOX_JIRA) lines.push('Can create and comment on tickets in the local sandbox Jira.')
    else lines.push(`Can use the MCP server ${m.key}${m.tools?.length ? `, only: ${m.tools.join(', ')}` : ' (all its tools)'}.`)
  }
  for (const profile of access.profiles) {
    const label = profile.description ? `${profile.description} (${profile.name})` : profile.name
    lines.push(catalog.profiles[profile.name]?.default ? `Always: ${label}.` : `Profile: ${label}.`)
  }
  if (p.access.tools.length) lines.push(`Extra rules for this pipeline: ${p.access.tools.join(', ')}.`)
  return { lines, problems }
}
