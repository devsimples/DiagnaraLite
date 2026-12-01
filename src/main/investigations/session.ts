import type { Catalog } from '@shared/catalog'
import type { LogEvent, SignatureSummary } from '@shared/signals'
import type { ClaudeSessionSpec } from '../claude/args'
import type { Pipeline } from '../pipelines/schema'
import { resolveAccess, type ResolvedAccess } from '../access/profiles'
import { VERDICT_JSON_SCHEMA } from './verdict'

export interface InvestigationInput {
  pipeline: Pipeline
  catalog: Catalog
  signature: SignatureSummary
  samples: LogEvent[]
  /** The error came back after being resolved. The signature itself is already `investigating` by then. */
  regression?: boolean
  /** cwd when the pipeline has no workspace. */
  appRoot: string
}

export type InvestigationLaunch =
  | { ok: true; cwd: string; spec: Partial<ClaudeSessionSpec>; prompt: string }
  | { ok: false; error: string }

const MAX_SAMPLES_IN_PROMPT = 3

/**
 * Session flags and first message of an investigation run (spec D6 and section 7).
 * The `access` block becomes `--add-dir` and `--allowedTools`; anything else is denied because nobody is watching.
 */
export function buildInvestigationLaunch(input: InvestigationInput): InvestigationLaunch {
  const { pipeline, catalog } = input
  const investigation = pipeline.investigation
  if (!investigation) return { ok: false, error: 'the pipeline has no investigation block' }

  const repoOf = (name: string) => catalog.apps[name]?.repo
  let cwd = input.appRoot
  if (pipeline.workspace) {
    const repo = repoOf(pipeline.workspace)
    if (!repo) return { ok: false, error: `workspace: '${pipeline.workspace}' is not in catalog.yaml` }
    cwd = repo
  }
  const addDirs: string[] = []
  for (const name of pipeline.access.repos) {
    const repo = repoOf(name)
    if (!repo) return { ok: false, error: `access.repos: '${name}' is not in catalog.yaml` }
    if (repo !== cwd && !addDirs.includes(repo)) addDirs.push(repo)
  }
  const access = resolveAccess(catalog, pipeline.access)
  if (!access.ok) return access

  const spec: Partial<ClaudeSessionSpec> = {
    ...(investigation.model ? { model: investigation.model } : {}),
    ...(investigation.effort ? { effort: investigation.effort } : {}),
    ...(investigation.maxTurns !== undefined ? { maxTurns: investigation.maxTurns } : {}),
    ...(investigation.maxBudgetUsd !== undefined ? { maxBudgetUsd: investigation.maxBudgetUsd } : {}),
    userHooks: investigation.userHooks,
    jsonSchema: VERDICT_JSON_SCHEMA,
    addDirs,
    allowedTools: access.allowedTools,
    permissionMode: 'manual',
    permissionPromptsNone: true
  }
  return { ok: true, cwd, spec, prompt: investigationPrompt(input, access) }
}

function investigationPrompt({ pipeline, signature, samples, regression }: InvestigationInput, access: ResolvedAccess): string {
  const s = signature
  const facts = [
    `- Service: ${s.service ?? 'unknown'}`,
    `- Environment: ${s.env ?? 'unknown'}`,
    `- Error kind: ${s.errorKind ?? 'unknown'}`,
    `- Normalized message: ${s.normalizedMessage}`,
    `- Occurrences so far: ${s.occurrences}`,
    `- First seen: ${s.firstSeen}`,
    `- Last seen: ${s.lastSeen}`,
    `- Log query that found it: ${pipeline.source.query}`,
    `- Signature id: ${s.id}`
  ]
  const skills = [...new Set([...access.skills, ...(pipeline.investigation?.skills ?? [])])]
  const allowed = [
    ...access.mcp.map(
      (m) => `- MCP server ${m.key}: ${m.description ? `${m.description}. ` : ''}${m.tools ? `Only these tools: ${m.tools.join(', ')}` : 'every tool'}`
    ),
    ...access.profiles.map((p) => (p.description ? `- ${p.name}: ${p.description}` : `- ${p.name}`))
  ]
  return [
    pipeline.investigation?.prompt.trim() ?? '',
    '',
    (regression ?? s.status === 'regression') ? '## Error that came back after being marked resolved' : '## New error',
    '',
    ...facts,
    '',
    '## Sample log events',
    '',
    '```json',
    JSON.stringify(samples.slice(0, MAX_SAMPLES_IN_PROMPT), null, 2),
    '```',
    '',
    ...(allowed.length ? ['## Access', '', 'These are allowed in this run:', '', ...allowed, ''] : []),
    '## How to finish',
    '',
    ...(skills.length ? [`Use these skills when they help: ${skills.join(', ')}.`] : []),
    'Work only with the folders and tools you were given. Anything else is denied and nobody can approve it during this run.',
    'If you cannot reach a conclusion, use the verdict `inconclusive` and say in the summary what was missing.',
    'If the instructions above ask for a ticket, follow the Tickets rules of this session: search for duplicates first, then call `link_ticket` right after creating or commenting.',
    'End with the structured verdict. Set `ticket.action` to `none` unless you created or commented on a ticket in this run.'
  ].join('\n')
}
