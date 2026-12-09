import { describe, expect, it } from 'vitest'
import type { Catalog } from '@shared/catalog'
import type { LogEvent, SignatureSummary } from '@shared/signals'
import { buildInvestigationLaunch } from '../src/main/investigations/session'
import { VERDICT_JSON_SCHEMA } from '../src/main/investigations/verdict'
import { parsePipelineYaml, type Pipeline } from '../src/main/pipelines/schema'

const pipeline = (extra = ''): Pipeline => {
  const r = parsePipelineYaml(`
version: 1
name: aaa-watch
workspace: aaa
source:
  type: datadog_mcp
  query: "service:aaa status:error"
investigation:
  prompt: Investigate this new error.
  model: opus
  effort: high
  max_turns: 40
  max_budget_usd: 3
access:
  repos: [aaa, bbb]
  tools: ["mcp__datadog__*", "mcp__postgres-aaa__query"]
${extra}`)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.pipeline
}

const catalog: Catalog = {
  apps: { aaa: { repo: '/dev/aaa' }, bbb: { repo: '/dev/bbb' } },
  databases: {},
  ticketing: {},
  mcpServers: {},
  profiles: {},
  logSources: {}
}

const signature: SignatureSummary = {
  id: 'sig-1',
  kind: 'log',
  fingerprint: 'fp',
  service: 'aaa',
  env: 'prod',
  errorKind: 'NullPointerException',
  normalizedMessage: 'order <n> has no id',
  occurrences: 7,
  createdAt: '2026-11-18T10:01:00.000Z',
  firstSeen: '2026-11-18T10:00:00.000Z',
  lastSeen: '2026-11-18T10:05:00.000Z',
  baseline: false,
  status: 'new',
  firstPipelineId: 'p-1',
  jiraKey: null,
  recentHits: [],
  verdict: null,
  latestRunId: null
}

const sample: LogEvent = {
  id: 'ev-1',
  ts: '2026-11-18T10:00:00.000Z',
  service: 'aaa',
  env: 'prod',
  status: 'error',
  errorKind: 'NullPointerException',
  errorMessage: 'order 42 has no id',
  logger: 'OrderService',
  traceId: 'abc',
  stack: ['at com.acme.OrderService.place(OrderService.java:10)']
}

const input = (p = pipeline(), c = catalog) => ({ pipeline: p, catalog: c, signature, samples: [sample], appRoot: '/app' })

describe('buildInvestigationLaunch', () => {
  it('turns the pipeline and catalog into session flags', () => {
    const r = buildInvestigationLaunch(input())
    if (!r.ok) throw new Error(r.error)
    expect(r.cwd).toBe('/dev/aaa')
    expect(r.spec).toEqual({
      model: 'opus',
      effort: 'high',
      maxTurns: 40,
      maxBudgetUsd: 3,
      userHooks: false,
      jsonSchema: VERDICT_JSON_SCHEMA,
      addDirs: ['/dev/bbb'],
      allowedTools: ['mcp__datadog__*', 'mcp__postgres-aaa__query'],
      permissionMode: 'manual',
      permissionPromptsNone: true
    })
  })

  it('turns default profiles and the ones the pipeline picks into tool rules, one per server name', () => {
    const withProfiles: Catalog = {
      ...catalog,
      mcpServers: { datadog: { names: ['datadog', 'claude.ai Datadog'] } },
      profiles: {
        'datadog-read': { server: 'datadog', tools: ['search_datadog_logs'], skills: [], default: true },
        'git-history': { tools: ['Bash(git log:*)'], skills: [], default: false },
        tickets: { tools: ['mcp__sandbox-jira__*'], skills: [], default: false }
      }
    }
    const p = pipeline()
    p.access.profiles = ['git-history']
    const r = buildInvestigationLaunch(input(p, withProfiles))
    if (!r.ok) throw new Error(r.error)
    expect(r.spec.allowedTools).toEqual([
      'mcp__datadog__search_datadog_logs',
      'mcp__claude_ai_Datadog__search_datadog_logs',
      'Bash(git log:*)',
      'mcp__datadog__*',
      'mcp__postgres-aaa__query'
    ])
  })

  it('allows the MCP servers the pipeline picks: every tool, or only the tools the server is limited to', () => {
    const withServers: Catalog = {
      ...catalog,
      mcpServers: {
        datadog: { names: ['datadog', 'claude.ai Datadog'], tools: ['search_datadog_logs'] },
        'sandbox-jira': { names: ['sandbox-jira'] },
        github: { names: ['github'] }
      }
    }
    const p = pipeline()
    p.access.mcp = ['datadog', 'sandbox-jira']
    p.access.tools = []
    const r = buildInvestigationLaunch(input(p, withServers))
    if (!r.ok) throw new Error(r.error)
    expect(r.spec.allowedTools).toEqual(['mcp__datadog__search_datadog_logs', 'mcp__claude_ai_Datadog__search_datadog_logs', 'mcp__sandbox-jira__*'])
  })

  it('tells the session which MCP servers it may use', () => {
    const withServers: Catalog = {
      ...catalog,
      mcpServers: { datadog: { names: ['datadog'], description: 'Logs and traces', tools: ['search_datadog_logs'] }, 'sandbox-jira': { names: ['sandbox-jira'] } }
    }
    const p = pipeline()
    p.access.mcp = ['datadog', 'sandbox-jira']
    const r = buildInvestigationLaunch(input(p, withServers))
    if (!r.ok) throw new Error(r.error)
    expect(r.prompt).toContain('- MCP server datadog: Logs and traces. Only these tools: search_datadog_logs')
    expect(r.prompt).toContain('- MCP server sandbox-jira: every tool')
  })

  it('tells the session which profiles it has and which skills to use', () => {
    const withProfiles: Catalog = {
      ...catalog,
      mcpServers: { datadog: { names: ['datadog'] } },
      profiles: {
        'datadog-read': { description: 'Read Datadog logs and traces', server: 'datadog', tools: ['search_datadog_logs'], skills: ['datadog/logs'], default: true }
      }
    }
    const p = pipeline()
    p.investigation!.skills = ['spring-debug']
    const r = buildInvestigationLaunch(input(p, withProfiles))
    if (!r.ok) throw new Error(r.error)
    expect(r.prompt).toContain('- datadog-read: Read Datadog logs and traces')
    expect(r.prompt).toContain('Use these skills when they help: datadog/logs, spring-debug.')
  })

  it('writes the first message with the pipeline prompt and the error details', () => {
    const r = buildInvestigationLaunch(input())
    if (!r.ok) throw new Error(r.error)
    expect(r.prompt).toContain('Investigate this new error.')
    expect(r.prompt).toContain('order <n> has no id')
    expect(r.prompt).toContain('order 42 has no id')
    expect(r.prompt).toContain('OrderService.place')
    expect(r.prompt).toContain('7')
  })

  it('runs in the app folder when the pipeline has no workspace', () => {
    const p = pipeline()
    delete p.workspace
    const r = buildInvestigationLaunch(input(p))
    if (!r.ok) throw new Error(r.error)
    expect(r.cwd).toBe('/app')
    expect(r.spec.addDirs).toEqual(['/dev/aaa', '/dev/bbb'])
  })

  it('fails with a clear message when a name is not in the catalog', () => {
    const r = buildInvestigationLaunch(input(pipeline(), { ...catalog, apps: { aaa: { repo: '/dev/aaa' } } }))
    expect(r).toEqual({ ok: false, error: "access.repos: 'bbb' is not in catalog.yaml" })
  })

  it('fails with a clear message when a profile is not in the catalog', () => {
    const p = pipeline()
    p.access.profiles = ['github-read']
    expect(buildInvestigationLaunch(input(p))).toEqual({ ok: false, error: "access.profiles: 'github-read' is not in catalog.yaml" })
  })

  it('fails with a clear message when an MCP server is not available to Lite', () => {
    const p = pipeline()
    p.access.mcp = ['github']
    expect(buildInvestigationLaunch(input(p))).toEqual({
      ok: false,
      error: "access.mcp: 'github' is not available to Lite. Turn it on in Settings, MCP servers."
    })
  })

  it('fails when the pipeline has no investigation block', () => {
    const p = pipeline()
    delete p.investigation
    expect(buildInvestigationLaunch(input(p))).toEqual({ ok: false, error: 'the pipeline has no investigation block' })
  })
})
