// Shared pieces of the smoke tests: a fake Datadog MCP server, a throwaway database and the built app.
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

export const APP_DIR = resolve(import.meta.dirname, '..')
export const SHOTS = process.env.SCREENSHOT_DIR ?? '/tmp/diagnara-lite-shots'
mkdirSync(SHOTS, { recursive: true })
const BIN = join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const PG = 'postgres://lite:lite@127.0.0.1:55437'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Fake Datadog MCP server named `smoke-datadog`. `events(params)` returns the log events of each poll.
 * The config carries a header key: without one the Lite client goes to the OAuth sign-in instead.
 */
export async function fakeDatadog(events) {
  const http = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks).toString('utf8')
    const server = new McpServer({ name: 'fake-datadog', version: '0' })
    server.registerTool('execute_code', { inputSchema: { code: z.string(), telemetry: z.object({ intent: z.string() }), timeout: z.number().optional() } }, async ({ code }) => {
      const params = JSON.parse(/const P = (\{.*?\});/.exec(code)[1])
      const value = { events: events(params), truncated: false, warnings: [] }
      return { content: [{ type: 'text', text: JSON.stringify({ outcome: 'success', success: true, value }) }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => void transport.close())
    await server.connect(transport)
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
  })
  await new Promise((r) => http.listen(0, '127.0.0.1', r))
  const dir = mkdtempSync(join(tmpdir(), 'lite-smoke-'))
  const configPath = join(dir, 'mcp.json')
  writeFileSync(configPath, JSON.stringify({ mcpServers: { 'smoke-datadog': { type: 'http', url: `http://127.0.0.1:${http.address().port}/mcp`, headers: { DD_API_KEY: 'smoke' } } } }))
  return { configPath, close: () => http.close() }
}

/** A new database the app migrates on start, dropped by `drop()`. `query()` runs SQL in it. */
export async function throwawayDatabase() {
  const name = `lite_smoke_${randomBytes(4).toString('hex')}`
  const run = async (db, sql, params) => {
    const c = new pg.Client({ connectionString: `${PG}/${db}` })
    await c.connect()
    try {
      return (await c.query(sql, params)).rows
    } finally {
      await c.end()
    }
  }
  await run('diagnara_lite', `CREATE DATABASE ${name}`)
  return {
    url: `${PG}/${name}`,
    query: (sql, params) => run(name, sql, params),
    drop: () => run('diagnara_lite', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  }
}

/**
 * Launches the built app and waits until the environment is ready.
 * By default it runs `out/` with the Electron from node_modules; `executablePath` runs an installed build instead.
 */
export async function launchApp(env, { executablePath = BIN, args = [APP_DIR] } = {}) {
  // Own ports, so a smoke test can run while the engineer's copy of the app is open.
  const ports = { LITE_MCP_PORT: '47833', LITE_OAUTH_PORT: '47834' }
  const app = await electron.launch({ executablePath, args, env: { ...process.env, ...ports, ...env }, timeout: 60_000 })
  app.process().stderr?.on('data', (d) => {
    const s = String(d)
    if (!s.includes('Debugger') && !s.includes('For help')) process.stdout.write(`[main:err] ${s}`)
  })
  const page = await app.firstWindow()
  page.on('console', (m) => m.type() === 'error' && console.log('[renderer:error]', m.text()))
  let status
  for (const deadline = Date.now() + 240_000; Date.now() < deadline; await sleep(1000)) {
    status = await page.evaluate(() => window.lite.system.status())
    if (status.ready) break
  }
  if (!status?.ready) {
    await app.close()
    throw new Error(`the app did not become ready: ${JSON.stringify(status)}`)
  }
  const shot = async (name) => {
    const f = join(SHOTS, `${name}.png`)
    await page.screenshot({ path: f })
    console.log('screenshot', f)
  }
  return { app, page, shot }
}

/** Collects PASS/FAIL lines and exits non-zero at the end when any check failed. */
export function checks() {
  const failures = []
  return {
    check(ok, label) {
      console.log(ok ? 'PASS' : 'FAIL', label)
      if (!ok) failures.push(label)
    },
    finish() {
      if (failures.length) {
        console.log(`\n${failures.length} check(s) failed`)
        process.exit(1)
      }
      console.log('\nall checks passed')
    }
  }
}

export async function waitFor(fn, timeoutMs, everyMs = 2000) {
  let last
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(everyMs)) {
    last = await fn()
    if (last) return last
  }
  return last
}

/** Text of the CodeMirror editor whose content has the aria-label `label`. */
export const editorText = (page, label) =>
  page.evaluate((l) => document.querySelector(`[aria-label="${l}"]`).closest('.cm-editor').parentElement.liteView.state.doc.toString(), label)

/** Selector of the CodeMirror editor content with the aria-label `label`, for typing into it. */
export const editorSelector = (label) => `.cm-content[aria-label="${label}"]`
