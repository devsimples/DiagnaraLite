import { describe, expect, it } from 'vitest'
import { parseCatalog } from '../src/main/catalog/catalog'
import { removeLogSource, setLogSource } from '../src/main/catalog/edit'

const parse = (text: string) => parseCatalog(text, '/home/eng')

describe('catalog log_sources', () => {
  it('reads Datadog API-key, Datadog MCP sign-in and New Relic entries', () => {
    const r = parse(`
log_sources:
  datadog-prod:
    provider: datadog
    site: EU1
    description: Production logs
  datadog-mcp:
    provider: datadog
    auth: mcp_oauth
  newrelic-prod:
    provider: newrelic
    region: EU
    account_id: "1234567"
`)
    expect(r.ok && r.catalog.logSources).toEqual({
      'datadog-prod': { provider: 'datadog', auth: 'api_keys', site: 'EU1', description: 'Production logs' },
      'datadog-mcp': { provider: 'datadog', auth: 'mcp_oauth', mcpServer: 'datadog' },
      'newrelic-prod': { provider: 'newrelic', region: 'EU', accountId: 1234567 }
    })
  })

  it('defaults to an empty map and to US1 and US', () => {
    expect(parse('apps: {}').ok && (parse('apps: {}') as { catalog: { logSources: unknown } }).catalog.logSources).toEqual({})
    const r = parse('log_sources:\n  dd:\n    provider: datadog\n  nr:\n    provider: newrelic\n    account_id: 1\n')
    expect(r.ok && r.catalog.logSources).toEqual({
      dd: { provider: 'datadog', auth: 'api_keys', site: 'US1' },
      nr: { provider: 'newrelic', region: 'US', accountId: 1 }
    })
  })

  it('rejects unknown providers, sites, a New Relic entry without account and names pipelines cannot use', () => {
    const r = parse(`
log_sources:
  a:
    provider: splunk
  b:
    provider: datadog
    site: MARS
  c:
    provider: newrelic
  Bad_Name:
    provider: datadog
`)
    expect(r.ok).toBe(false)
    const paths = r.ok ? [] : r.errors.map((e) => e.path)
    expect(paths).toEqual(expect.arrayContaining(['log_sources.a.provider', 'log_sources.b.site', 'log_sources.c.account_id', 'log_sources.Bad_Name']))
  })

  it('never accepts keys in the catalog', () => {
    const r = parse('log_sources:\n  dd:\n    provider: datadog\n    api_key: abc\n')
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.errors[0]?.message).toMatch(/keys are stored encrypted/)
  })
})

describe('setLogSource and removeLogSource', () => {
  const base = '# my catalog\napps: {}\n'

  it('adds an entry in catalog shape and keeps comments', () => {
    const yaml = setLogSource(base, 'newrelic-prod', { provider: 'newrelic', region: 'EU', accountId: 42, description: 'Prod' })
    expect(yaml).toContain('# my catalog')
    const r = parse(yaml)
    expect(r.ok && r.catalog.logSources['newrelic-prod']).toEqual({ provider: 'newrelic', region: 'EU', accountId: 42, description: 'Prod' })
  })

  it('replaces an entry and removes it', () => {
    let yaml = setLogSource(base, 'dd', { provider: 'datadog', auth: 'api_keys', site: 'US1' })
    yaml = setLogSource(yaml, 'dd', { provider: 'datadog', auth: 'mcp_oauth', mcpServer: 'datadog' })
    const r = parse(yaml)
    expect(r.ok && r.catalog.logSources.dd).toEqual({ provider: 'datadog', auth: 'mcp_oauth', mcpServer: 'datadog' })
    expect(yaml).not.toContain('site')
    const removed = parse(removeLogSource(yaml, 'dd'))
    expect(removed.ok && removed.catalog.logSources).toEqual({})
  })
})
