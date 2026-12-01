import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { LiteMcpServer, type PipelineToolHandlers } from '../src/main/mcp/server'

const seen: unknown[][] = []
const pipelines: PipelineToolHandlers = {
  catalog: async (runId) => ({ runId, logSources: [] }),
  schema: async () => ({ jsonSchema: {}, example: 'version: 1' }),
  validate: async (_runId, yaml) => ({ ok: yaml !== 'bad', errors: [] }),
  create: async (runId, yaml) => {
    seen.push(['create', runId, yaml])
    if (yaml === 'bad') throw new Error("source.connection: 'nope' is not a log source")
    return { id: 'p1', name: 'aaa', status: 'draft' }
  },
  update: async (runId, id, yaml) => ({ id, runId, yaml }),
  list: async () => [],
  dryRun: async (_runId, id, lookback) => ({ id, lookback }),
  runNow: async () => ({ started: true })
}
const fail = async () => {
  throw new Error('not used')
}
const server = new LiteMcpServer({
  requestHuman: fail,
  signatureSearch: fail,
  linkTicket: fail,
  setSignatureStatus: fail,
  jira: { create: fail, get: fail, search: fail, comment: fail },
  pipelines
})
let url: string

beforeAll(async () => {
  url = (await server.start(0)).url
})
afterAll(async () => server.stop())

async function connect() {
  const client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { 'X-Lite-Run-Id': 'chat-1' } } }))
  return client
}
const text = (res: object) => (res as { content: { text: string }[] }).content[0]!.text

describe('pipeline tools of the Lite MCP server', () => {
  it('lists the pipeline tools, and none of them activates a pipeline', async () => {
    const client = await connect()
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining(['catalog_get', 'pipeline_schema', 'pipeline_validate', 'pipeline_create', 'pipeline_update', 'pipeline_list', 'pipeline_dry_run', 'pipeline_run_now'])
    )
    expect(names.some((n) => /activate/.test(n))).toBe(false)
    await client.close()
  })

  it('passes the run id and arguments through and returns JSON', async () => {
    const client = await connect()
    const created = await client.callTool({ name: 'pipeline_create', arguments: { yaml: 'version: 1' } })
    expect(JSON.parse(text(created))).toEqual({ id: 'p1', name: 'aaa', status: 'draft' })
    expect(seen.at(-1)).toEqual(['create', 'chat-1', 'version: 1'])
    const dry = await client.callTool({ name: 'pipeline_dry_run', arguments: { id: 'p1', lookback: '30m' } })
    expect(JSON.parse(text(dry))).toEqual({ id: 'p1', lookback: '30m' })
    await client.close()
  })

  it('returns a tool error with the message when the handler refuses', async () => {
    const client = await connect()
    const r = (await client.callTool({ name: 'pipeline_create', arguments: { yaml: 'bad' } })) as { isError?: boolean }
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/'nope' is not a log source/)
    await client.close()
  })
})
