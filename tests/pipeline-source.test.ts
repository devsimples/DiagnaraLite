import { describe, expect, it } from 'vitest'
import type { Catalog } from '@shared/catalog'
import { emptyCatalog } from '../src/main/catalog/catalog'
import { checkPipelineSource } from '../src/main/pipelines/source-check'
import { parsePipelineYaml, type Pipeline } from '../src/main/pipelines/schema'

const pipeline = (source: string) => `
version: 1
name: pp
source:
${source}
`

const parsed = (source: string): Pipeline => {
  const r = parsePipelineYaml(pipeline(source))
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.pipeline
}

describe('pipeline source', () => {
  it('reads a source that points to a log source of the catalog', () => {
    const p = parsed(`  connection: newrelic-prod
  event_type: TransactionError
  query: "appName = 'aaa'"
  fields:
    service: app.name
  interval: 1m`)
    expect(p.source).toEqual({
      connection: 'newrelic-prod',
      query: "appName = 'aaa'",
      intervalMs: 60_000,
      lookbackMs: 600_000,
      eventType: 'TransactionError',
      fields: { service: 'app.name' }
    })
  })

  it('keeps the old Datadog MCP format working as an implicit connection', () => {
    const p = parsed(`  type: datadog_mcp
  server: dd-mcp
  query: "service:a"`)
    expect(p.source).toMatchObject({ connection: 'mcp:dd-mcp', implicitMcpServer: 'dd-mcp', query: 'service:a' })
    expect(parsed(`  type: datadog_mcp\n  query: "service:a"`).source).toMatchObject({ connection: 'mcp:datadog', implicitMcpServer: 'datadog' })
  })

  it('asks for a connection when the source has neither connection nor type', () => {
    const r = parsePipelineYaml(pipeline('  query: "service:a"'))
    expect(r.ok ? [] : r.errors.map((e) => e.path)).toContain('source.connection')
  })
})

describe('checkPipelineSource', () => {
  const catalog: Catalog = {
    ...emptyCatalog(),
    logSources: {
      'datadog-prod': { provider: 'datadog', auth: 'api_keys', site: 'US1' },
      'newrelic-prod': { provider: 'newrelic', region: 'US', accountId: 1 }
    }
  }

  it('accepts known connections and old-format pipelines without a catalog entry', () => {
    expect(checkPipelineSource(parsed('  connection: datadog-prod\n  query: "service:a"'), catalog)).toEqual([])
    expect(checkPipelineSource(parsed('  type: datadog_mcp\n  query: "service:a"'), emptyCatalog())).toEqual([])
  })

  it('rejects a connection that is not in the catalog, pointing to Settings', () => {
    const errors = checkPipelineSource(parsed('  connection: nope\n  query: "x"'), catalog)
    expect(errors).toEqual([{ path: 'source.connection', message: expect.stringMatching(/'nope' is not a log source.*Settings > Log sources/) }])
  })

  it('rejects New Relic fields on a Datadog source', () => {
    const errors = checkPipelineSource(parsed('  connection: datadog-prod\n  event_type: Log\n  query: "service:a"'), catalog)
    expect(errors.map((e) => e.path)).toEqual(['source.event_type'])
  })

  it('rejects a New Relic query that sets its own window or limit', () => {
    const errors = checkPipelineSource(parsed(`  connection: newrelic-prod\n  query: "level = 'ERROR' SINCE 1 day ago"`), catalog)
    expect(errors).toEqual([{ path: 'source.query', message: expect.stringMatching(/SINCE/) }])
  })
})
