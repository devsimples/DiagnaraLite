import { describe, expect, it } from 'vitest'
import type { Catalog } from '@shared/catalog'
import { emptyCatalog } from '../src/main/catalog/catalog'
import { describePipeline } from '../src/main/pipelines/describe'
import { parsePipelineYaml, type Pipeline } from '../src/main/pipelines/schema'

const catalog: Catalog = {
  ...emptyCatalog(),
  apps: { aaa: { repo: '/dev/aaa' }, bbb: { repo: '/dev/bbb' } },
  mcpServers: {
    datadog: { names: ['datadog'], description: 'Logs and traces', tools: ['search_datadog_logs', 'get_datadog_trace'] },
    'sandbox-jira': { names: ['sandbox-jira'] }
  },
  profiles: { 'git-history': { description: 'Read the git history', tools: ['Bash(git log:*)'], skills: [], default: true } },
  logSources: { 'datadog-us1': { provider: 'datadog', auth: 'api_keys', site: 'US1' } }
}

const parse = (yaml: string): Pipeline => {
  const r = parsePipelineYaml(yaml)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.pipeline
}

const watchOnly = parse(`
version: 1
name: aaa-errors
source:
  connection: datadog-us1
  query: "service:aaa status:error"
  interval: 5m
`)

const investigating = parse(`
version: 1
name: aaa-investigate
workspace: aaa
source:
  connection: datadog-us1
  query: "service:aaa status:error"
baseline:
  since: "2026-11-20T00:00:00-03:00"
investigation:
  prompt: Investigate.
  model: sonnet
  max_turns: 30
  max_budget_usd: 2
access:
  repos: [aaa, bbb]
  mcp: [datadog, sandbox-jira]
  tools: ["Bash(git diff:*)"]
`)

describe('describePipeline', () => {
  it('says where a watch-only pipeline reads from and that it opens no Claude session', () => {
    const d = describePipeline(watchOnly, catalog)
    expect(d.problems).toEqual([])
    expect(d.lines).toEqual([
      'Reads logs from datadog-us1 (Datadog US1, without Claude) every 5 min: service:aaa status:error',
      'Only watches: new errors show up on the board. No Claude session is opened.'
    ])
  })

  it('lists what an investigating pipeline may do, in plain language', () => {
    const d = describePipeline(investigating, catalog)
    expect(d.problems).toEqual([])
    expect(d.lines).toEqual([
      'Reads logs from datadog-us1 (Datadog US1, without Claude) every 2 min: service:aaa status:error',
      'Errors seen before 2026-11-20 03:00 UTC count as known and are never investigated.',
      'Investigates a new error when you click Investigate on the board (model sonnet, up to 30 turns, budget US$ 2).',
      'Works in the aaa repository and can read the code of aaa and bbb.',
      'Can use the MCP server datadog, only: search_datadog_logs, get_datadog_trace.',
      'Can create and comment on tickets in the local sandbox Jira.',
      'Always: Read the git history (git-history).',
      'Extra rules for this pipeline: Bash(git diff:*).'
    ])
  })

  it('warns that automatic investigation spends the plan', () => {
    const auto = parse(`
version: 1
name: aaa-auto
source:
  connection: datadog-us1
  query: q
investigation:
  prompt: Investigate.
  auto: true
`)
    expect(describePipeline(auto, catalog).lines).toContain('Investigates every new error on its own: each one opens a Claude session and uses your plan.')
  })

  it('reports what stops activation: unknown log source, repos and MCP servers', () => {
    const broken = parse(`
version: 1
name: broken
workspace: zzz
source:
  connection: nope
  query: q
investigation:
  prompt: x
access:
  repos: [aaa, yyy]
  mcp: [github]
`)
    expect(describePipeline(broken, catalog).problems).toEqual([
      expect.stringMatching(/^source\.connection: 'nope' is not a log source/),
      'Not in catalog.yaml: zzz, yyy.',
      "access.mcp: 'github' is not available to Lite. Turn it on in Settings, MCP servers."
    ])
  })

  it('describes the old Datadog MCP format', () => {
    const old = parse('version: 1\nname: old-one\nsource:\n  type: datadog_mcp\n  query: q\n')
    expect(describePipeline(old, emptyCatalog()).lines[0]).toBe('Reads logs through the Datadog MCP server "datadog" (old format, without Claude) every 2 min: q')
  })
})
