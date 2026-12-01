import { describe, expect, it } from 'vitest'
import { setMcpAvailable, setMcpTools } from '../src/main/catalog/edit'
import { parseCatalog } from '../src/main/catalog/catalog'

const servers = (yaml: string) => {
  const r = parseCatalog(yaml, '/home')
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.catalog.mcpServers
}

describe('setMcpAvailable', () => {
  it('turning a server on adds it to mcp_servers with every tool, keeping the rest of the file', () => {
    const before = '# my apps\napps:\n  aaa:\n    repo: /dev/aaa # main repo\n'
    const r = setMcpAvailable(before, { name: 'claude.ai GitHub', available: true })
    if (!r.ok) throw new Error(r.error)
    expect(r.yaml).toContain('# my apps')
    expect(r.yaml).toContain('repo: /dev/aaa # main repo')
    expect(servers(r.yaml)).toEqual({ github: { names: ['claude.ai GitHub'] } })
  })

  it('turning a server on as another name of an available server adds the name to it', () => {
    const r = setMcpAvailable('mcp_servers:\n  datadog:\n    names: [datadog]\n    tools: [search_datadog_logs]\n', {
      name: 'claude.ai Datadog',
      available: true,
      sameAs: 'datadog'
    })
    if (!r.ok) throw new Error(r.error)
    expect(servers(r.yaml)).toEqual({ datadog: { names: ['datadog', 'claude.ai Datadog'], tools: ['search_datadog_logs'] } })
  })

  it('turning a server off removes its name, and the whole entry with the last name', () => {
    const yaml = 'mcp_servers:\n  datadog:\n    names: [datadog, "claude.ai Datadog"]\n  sandbox-jira: {}\n'
    const one = setMcpAvailable(yaml, { name: 'claude.ai Datadog', available: false })
    if (!one.ok) throw new Error(one.error)
    expect(servers(one.yaml)).toEqual({ datadog: { names: ['datadog'] }, 'sandbox-jira': { names: ['sandbox-jira'] } })
    const both = setMcpAvailable(one.yaml, { name: 'sandbox-jira', available: false })
    if (!both.ok) throw new Error(both.error)
    expect(servers(both.yaml)).toEqual({ datadog: { names: ['datadog'] } })
  })
})

describe('setMcpTools', () => {
  it('limits a server to a list of tools, and an empty list lifts the limit', () => {
    const limited = setMcpTools('mcp_servers:\n  datadog:\n    names: [datadog] # keep\n', 'datadog', ['search_datadog_logs', 'get_datadog_trace'])
    expect(limited).toContain('# keep')
    expect(servers(limited).datadog).toEqual({ names: ['datadog'], tools: ['search_datadog_logs', 'get_datadog_trace'] })
    expect(servers(setMcpTools(limited, 'datadog', [])).datadog).toEqual({ names: ['datadog'] })
  })
})
