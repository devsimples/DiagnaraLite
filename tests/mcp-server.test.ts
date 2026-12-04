import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { SandboxIssue } from '@shared/tickets'
import { LiteMcpServer, LITE_MCP_NAME, SANDBOX_JIRA_MCP_NAME } from '../src/main/mcp/server'

const calls: { runId: string | undefined; question: string; context?: string }[] = []
const links: unknown[] = []
const moves: unknown[] = []
const deletions: unknown[] = []
const issues: SandboxIssue[] = []
const server = new LiteMcpServer({
  requestHuman: async (runId, question, context) => {
    calls.push({ runId, question, ...(context ? { context } : {}) })
    return 'Pergunta registrada.'
  },
  signatureSearch: async (_runId, query) => ({ signatures: [{ id: 'sig-1', query }] }),
  linkTicket: async (runId, input) => {
    links.push({ runId, ...input })
    return 'Linked.'
  },
  setSignatureStatus: async (runId, input) => {
    moves.push({ runId, ...input })
    return { moved: input.ids.map((id) => ({ id, from: 'new' as const, to: input.status })), skipped: [] }
  },
  deleteSignatures: async (runId, input) => {
    deletions.push({ runId, ...input })
    return { deleted: input.ids.map((id) => ({ id, service: 'aaa', message: 'boom', status: 'new' as const })), skipped: [] }
  },
  jira: {
    create: async (input) => {
      const issue: SandboxIssue = { ...input, key: `${input.project}-${issues.length + 1}`, status: 'Open', labels: [], createdAt: 'now', comments: [] }
      issues.push(issue)
      return issue
    },
    get: async (key) => issues.find((i) => i.key === key),
    search: async ({ text }) => issues.filter((i) => !text || i.summary.includes(text)),
    comment: async (key, body) => {
      issues.find((i) => i.key === key)?.comments.push({ body, createdAt: 'now' })
    }
  }
})
let url: string

beforeAll(async () => {
  url = (await server.start(0)).url
})
afterAll(async () => server.stop())

async function connect(headers: Record<string, string> = {}, at = url) {
  const client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(at), { requestInit: { headers } }))
  return client
}
const text = (res: object) => ((res as { content: { text: string }[] }).content)[0]!.text

describe('LiteMcpServer', () => {
  it('listens on loopback only', () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  })

  it('lists request_human', async () => {
    const client = await connect()
    const tools = await client.listTools()
    expect(tools.tools.map((t) => t.name)).toContain('request_human')
    await client.close()
  })

  it('passes the run id from the header to request_human', async () => {
    const client = await connect({ 'X-Lite-Run-Id': 'run-123' })
    const res = await client.callTool({ name: 'request_human', arguments: { question: 'Qual banco?', context: 'tentei o AAA' } })
    expect(res.content).toEqual([{ type: 'text', text: 'Pergunta registrada.' }])
    expect(calls.at(-1)).toEqual({ runId: 'run-123', question: 'Qual banco?', context: 'tentei o AAA' })
    await client.close()
  })

  it('builds a Claude Code MCP config for a run, with the sandbox Jira next to it', () => {
    const config = server.configFor('run-9') as { mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }> }
    expect(config.mcpServers[LITE_MCP_NAME]).toEqual({ type: 'http', url, headers: { 'X-Lite-Run-Id': 'run-9' } })
    expect(config.mcpServers[SANDBOX_JIRA_MCP_NAME]).toMatchObject({ type: 'http', url: url.replace(/\/mcp$/, '/sandbox-jira/mcp') })
  })

  it('answers signature_search and passes link_ticket with the run id', async () => {
    const client = await connect({ 'X-Lite-Run-Id': 'run-7' })
    const found = await client.callTool({ name: 'signature_search', arguments: { text: 'cart' } })
    expect(JSON.parse(text(found))).toEqual({ signatures: [{ id: 'sig-1', query: { text: 'cart' } }] })
    const linked = await client.callTool({ name: 'link_ticket', arguments: { key: 'CHK-1', action: 'created' } })
    expect(text(linked)).toBe('Linked.')
    expect(links.at(-1)).toEqual({ runId: 'run-7', key: 'CHK-1', action: 'created' })
    await client.close()
  })

  it('filters signature_search by board status and linked ticket', async () => {
    const client = await connect()
    const found = await client.callTool({ name: 'signature_search', arguments: { statuses: ['ticketed', 'triaged'], ticket: 'INC-1' } })
    expect(JSON.parse(text(found))).toEqual({ signatures: [{ id: 'sig-1', query: { statuses: ['ticketed', 'triaged'], ticket: 'INC-1' } }] })
    await client.close()
  })

  it('moves cards with signature_set_status, passing the run id', async () => {
    const client = await connect({ 'X-Lite-Run-Id': 'chat-1' })
    const res = await client.callTool({ name: 'signature_set_status', arguments: { ids: ['sig-1', 'sig-2'], status: 'resolved' } })
    expect(JSON.parse(text(res))).toEqual({
      moved: [
        { id: 'sig-1', from: 'new', to: 'resolved' },
        { id: 'sig-2', from: 'new', to: 'resolved' }
      ],
      skipped: []
    })
    expect(moves.at(-1)).toEqual({ runId: 'chat-1', ids: ['sig-1', 'sig-2'], status: 'resolved' })
    await client.close()
  })

  it.each(['investigating', 'ticketed', 'baseline', 'regression'])('does not let signature_set_status set %s, which the app manages', async (status) => {
    const client = await connect()
    const before = moves.length
    const res = await client.callTool({ name: 'signature_set_status', arguments: { ids: ['sig-1'], status } })
    expect(res.isError).toBe(true)
    expect(moves.length).toBe(before)
    await client.close()
  })

  it('deletes cards with signature_delete, passing the run id', async () => {
    const client = await connect({ 'X-Lite-Run-Id': 'chat-1' })
    const res = await client.callTool({ name: 'signature_delete', arguments: { ids: ['sig-1'] } })
    expect(JSON.parse(text(res))).toEqual({ deleted: [{ id: 'sig-1', service: 'aaa', message: 'boom', status: 'new' }], skipped: [] })
    expect(deletions.at(-1)).toEqual({ runId: 'chat-1', ids: ['sig-1'] })
    await client.close()
  })
})

describe('sandbox Jira MCP', () => {
  it('creates, finds, comments and reads issues', async () => {
    const client = await connect({}, url.replace(/\/mcp$/, '/sandbox-jira/mcp'))
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['add_comment', 'create_issue', 'get_issue', 'search_issues'])
    const created = JSON.parse(text(await client.callTool({ name: 'create_issue', arguments: { project: 'CHK', type: 'Bug', summary: 'Null cart', description: 'NPE' } })))
    expect(created).toMatchObject({ key: 'CHK-1', url: 'sandbox://CHK-1' })
    const found = JSON.parse(text(await client.callTool({ name: 'search_issues', arguments: { text: 'cart' } })))
    expect(found.issues.map((i: { key: string }) => i.key)).toEqual(['CHK-1'])
    await client.callTool({ name: 'add_comment', arguments: { key: 'CHK-1', body: 'again' } })
    const issue = JSON.parse(text(await client.callTool({ name: 'get_issue', arguments: { key: 'CHK-1' } })))
    expect(issue.comments.map((c: { body: string }) => c.body)).toEqual(['again'])
    const missing = await client.callTool({ name: 'get_issue', arguments: { key: 'CHK-9' } })
    expect(missing.isError).toBe(true)
    await client.close()
  })
})
