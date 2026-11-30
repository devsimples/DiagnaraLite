import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { resolveMcpServer } from '../src/main/sources/datadog/config'
import { waitForOAuthCallback } from '../src/main/sources/datadog/callback-server'
import { DatadogOAuthProvider, MemorySecretStore } from '../src/main/sources/datadog/oauth'
import { DatadogMcpClient } from '../src/main/sources/datadog/client'

describe('resolveMcpServer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lite-cfg-'))
  const home = join(dir, 'home')
  const project = join(dir, 'project')

  beforeAll(() => {
    const { mkdirSync } = require('node:fs') as typeof import('node:fs')
    mkdirSync(home)
    mkdirSync(project)
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { datadog: { type: 'http', url: 'https://user.example/mcp', headers: { A: '1' } } },
        projects: { [project]: { mcpServers: { local: { type: 'http', url: 'https://local.example/mcp' } } } }
      })
    )
    writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { type: 'http', url: 'https://shared.example/mcp' } } }))
  })

  it('finds a server in local, project and user scope, local first', () => {
    expect(resolveMcpServer('datadog', { homeDir: home, projectDir: project })).toEqual({ url: 'https://user.example/mcp', headers: { A: '1' }, scope: 'user' })
    expect(resolveMcpServer('shared', { homeDir: home, projectDir: project })).toMatchObject({ url: 'https://shared.example/mcp', scope: 'project' })
    expect(resolveMcpServer('local', { homeDir: home, projectDir: project })).toMatchObject({ url: 'https://local.example/mcp', scope: 'local' })
  })

  it('checks an extra config file first when one is given', () => {
    const extra = join(dir, 'extra.json')
    writeFileSync(extra, JSON.stringify({ mcpServers: { datadog: { type: 'http', url: 'https://extra.example/mcp' } } }))
    expect(resolveMcpServer('datadog', { homeDir: home, projectDir: project, extraConfigPath: extra })).toMatchObject({ url: 'https://extra.example/mcp', scope: 'extra' })
  })

  it('explains when the server is missing or not HTTP', () => {
    expect(() => resolveMcpServer('nope', { homeDir: home, projectDir: project })).toThrow(/not configured/)
  })
})

describe('waitForOAuthCallback', () => {
  it('resolves with the code when the state matches', async () => {
    const pending = waitForOAuthCallback({ port: 0, expectedState: 's1', timeoutMs: 5_000 })
    const { port } = await pending.ready
    const res = await fetch(`http://127.0.0.1:${port}/oauth/callback?code=abc&state=s1`)
    expect(res.status).toBe(200)
    expect(await pending.code).toBe('abc')
  })

  it('rejects a callback with the wrong state', async () => {
    const pending = waitForOAuthCallback({ port: 0, expectedState: 's1', timeoutMs: 5_000 })
    const { port } = await pending.ready
    const rejected = expect(pending.code).rejects.toThrow(/state/)
    await fetch(`http://127.0.0.1:${port}/oauth/callback?code=abc&state=evil`)
    await rejected
  })

  it('rejects when the provider returns an error', async () => {
    const pending = waitForOAuthCallback({ port: 0, expectedState: 's1', timeoutMs: 5_000 })
    const { port } = await pending.ready
    const rejected = expect(pending.code).rejects.toThrow(/access_denied/)
    await fetch(`http://127.0.0.1:${port}/oauth/callback?error=access_denied&state=s1`)
    await rejected
  })
})

describe('DatadogOAuthProvider', () => {
  it('persists client information, tokens and the code verifier', async () => {
    const store = new MemorySecretStore()
    const opened: string[] = []
    const provider = new DatadogOAuthProvider(store, { serverUrl: 'https://dd.example/mcp', redirectUrl: 'http://127.0.0.1:47824/oauth/callback', openBrowser: (u) => opened.push(u) })
    expect(provider.clientMetadata).toMatchObject({ client_name: 'Log Poller', token_endpoint_auth_method: 'none', redirect_uris: ['http://127.0.0.1:47824/oauth/callback'] })
    await provider.saveClientInformation({ client_id: 'c1' })
    await provider.saveTokens({ access_token: 't', token_type: 'Bearer' })
    await provider.saveCodeVerifier('v')
    const again = new DatadogOAuthProvider(store, { serverUrl: 'https://dd.example/mcp', redirectUrl: 'http://127.0.0.1:47824/oauth/callback', openBrowser: () => {} })
    expect(await again.clientInformation()).toEqual({ client_id: 'c1' })
    expect(await again.tokens()).toEqual({ access_token: 't', token_type: 'Bearer' })
    expect(await again.codeVerifier()).toBe('v')
    await provider.redirectToAuthorization(new URL('https://dd.example/authorize?x=1'))
    expect(opened).toEqual(['https://dd.example/authorize?x=1'])
  })
})

describe('DatadogMcpClient', () => {
  let http: Server
  let url: string
  const seenHeaders: string[] = []
  const calls: { code: string; intent: string }[] = []

  beforeAll(async () => {
    http = createServer(async (req, res) => {
      seenHeaders.push(String(req.headers['dd_api_key'] ?? ''))
      if (req.headers['dd_api_key'] !== 'good') {
        res.writeHead(401).end('{"errors":["Unauthorized"]}')
        return
      }
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const server = new McpServer({ name: 'fake-datadog', version: '0' })
      server.registerTool('execute_code', { inputSchema: { code: z.string(), telemetry: z.object({ intent: z.string() }) } }, async ({ code, telemetry }) => {
        calls.push({ code, intent: telemetry.intent })
        const value = { events: [{ id: 'e1', ts: '2026-11-18T00:00:00Z', service: 's', env: 'prod', status: 'error', errorKind: null, errorMessage: 'boom', logger: null, traceId: null, stack: [] }], truncated: false, warnings: [] }
        return { content: [{ type: 'text', text: JSON.stringify({ outcome: 'success', success: true, value }) }] }
      })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => void transport.close())
      await server.connect(transport)
      const body = Buffer.concat(chunks).toString('utf8')
      await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
    })
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  })
  afterAll(() => {
    http.closeAllConnections()
    http.close()
  })

  it('polls with header credentials and a neutral telemetry intent', async () => {
    const client = new DatadogMcpClient({ url, headers: { DD_API_KEY: 'good' } })
    const result = await client.poll({ query: 'status:error', from: '2026-11-18T00:00:00Z', to: '2026-11-18T00:05:00Z', pageLimit: 100, maxPages: 2 })
    expect(result.events.map((e) => e.id)).toEqual(['e1'])
    expect(calls.at(-1)?.code).toContain('"query":"status:error"')
    expect(calls.at(-1)?.intent).toBe('Poll recent error logs for a monitored service')
    expect(client.status).toBe('connected')
    await client.close()
  })

  it('reports that a sign-in is needed when the server refuses the credentials and no login exists', async () => {
    const provider = new DatadogOAuthProvider(new MemorySecretStore(), { serverUrl: url, redirectUrl: 'http://127.0.0.1:1/oauth/callback', openBrowser: () => {} })
    const client = new DatadogMcpClient({ url, headers: { DD_API_KEY: 'bad' }, oauth: provider })
    await expect(client.poll({ query: 'x', from: 'a', to: 'b', pageLimit: 1, maxPages: 1 })).rejects.toThrow(/sign in/i)
    expect(client.status).toBe('needs_login')
    await client.close()
  })
})
