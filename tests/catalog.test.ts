import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadCatalog, parseCatalog } from '../src/main/catalog/catalog'

describe('parseCatalog', () => {
  it('reads apps, databases and ticketing and expands ~ in repo paths', () => {
    const r = parseCatalog(
      `
apps:
  aaa:
    repo: ~/dev/aaa
    datadog_service: aaa
    description: Orders API
databases:
  AAA:
    mcp_server: postgres-aaa
    tools: [query]
ticketing:
  jira:
    mcp_server: claude_ai_Atlassian
`,
      '/Users/me'
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.catalog.apps.aaa).toEqual({ repo: '/Users/me/dev/aaa', datadogService: 'aaa', description: 'Orders API' })
    expect(r.catalog.databases.AAA).toEqual({ mcpServer: 'postgres-aaa', tools: ['query'] })
    expect(r.catalog.ticketing.jira).toEqual({ mcpServer: 'claude_ai_Atlassian' })
  })

  it('reads MCP servers and access profiles', () => {
    const r = parseCatalog(
      `
mcp_servers:
  datadog:
    names: [datadog, "claude.ai Datadog"]
    description: Logs and traces
  sandbox-jira: {}
profiles:
  datadog-read:
    description: Read Datadog
    server: datadog
    tools: [search_datadog_logs, get_datadog_trace]
    skills: [datadog/logs]
    default: true
  git-history:
    tools: ["Bash(git log:*)"]
`,
      '/Users/me'
    )
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.catalog.mcpServers).toEqual({
      datadog: { names: ['datadog', 'claude.ai Datadog'], description: 'Logs and traces' },
      'sandbox-jira': { names: ['sandbox-jira'] }
    })
    expect(r.catalog.profiles).toEqual({
      'datadog-read': { description: 'Read Datadog', server: 'datadog', tools: ['search_datadog_logs', 'get_datadog_trace'], skills: ['datadog/logs'], default: true },
      'git-history': { tools: ['Bash(git log:*)'], skills: [], default: false }
    })
  })

  it('reads the tools an MCP server is limited to, and no limit when tools is missing', () => {
    const r = parseCatalog('mcp_servers:\n  datadog:\n    tools: [search_datadog_logs]\n  sandbox-jira: {}\n', '/Users/me')
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.catalog.mcpServers).toEqual({ datadog: { names: ['datadog'], tools: ['search_datadog_logs'] }, 'sandbox-jira': { names: ['sandbox-jira'] } })
  })

  it('rejects a profile whose server is not in mcp_servers', () => {
    const r = parseCatalog('profiles:\n  p:\n    server: github\n    tools: [search]\n', '/Users/me')
    expect(r).toEqual({ ok: false, errors: [{ path: 'profiles.p.server', message: "'github' is not in mcp_servers" }] })
  })

  it('rejects full tool names in a profile that has a server, since the prefix is added for each server name', () => {
    const r = parseCatalog('mcp_servers:\n  datadog: {}\nprofiles:\n  p:\n    server: datadog\n    tools: [search_datadog_logs, mcp__datadog__get_datadog_trace]\n', '/Users/me')
    expect(r).toEqual({
      ok: false,
      errors: [{ path: 'profiles.p.tools.1', message: 'write only the tool name, like get_datadog_trace; Lite adds mcp__<server>__ for each server name' }]
    })
  })

  it('reports what is wrong', () => {
    const r = parseCatalog('apps:\n  aaa:\n    datadog_service: aaa\n', '/Users/me')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors[0]?.path).toBe('apps.aaa.repo')
  })
})

describe('loadCatalog', () => {
  it('returns an empty catalog when the file does not exist', () => {
    const r = loadCatalog(join(mkdtempSync(join(tmpdir(), 'lite-cat-')), 'catalog.yaml'), '/Users/me')
    expect(r).toEqual({ ok: true, catalog: { apps: {}, databases: {}, ticketing: {}, mcpServers: {}, profiles: {}, logSources: {} }, missing: true })
  })

  it('reads the file when it exists', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'lite-cat-')), 'catalog.yaml')
    writeFileSync(file, 'apps:\n  b:\n    repo: /repos/b\n')
    const r = loadCatalog(file, '/Users/me')
    expect(r.ok && r.catalog.apps.b?.repo).toBe('/repos/b')
  })
})
