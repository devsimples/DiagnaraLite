// Smoke test of slice 4 against the built app, with a fake Datadog MCP server and a throwaway database.
// No Claude calls, no real Datadog calls. Usage: npm run build && node scripts/smoke-pipeline.mjs
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

const APP_DIR = resolve(import.meta.dirname, '..')
const SHOTS = process.env.SCREENSHOT_DIR ?? '/tmp/diagnara-lite-shots'
mkdirSync(SHOTS, { recursive: true })
const BIN = join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const PG = 'postgres://lite:lite@127.0.0.1:55437'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- fake Datadog MCP server ------------------------------------------------
const calls = []
function fakeEvents(from, to) {
  const end = new Date(to).getTime()
  const at = (s) => new Date(end - s * 1000).toISOString()
  const base = { env: 'prod', status: 'error', traceId: null, logger: 'com.example.checkout.Api' }
  const isBaseline = end < Date.now() - 30_000
  if (isBaseline) {
    return [{ ...base, id: randomUUID(), ts: at(600), service: 'checkout', errorKind: 'SocketTimeoutException', errorMessage: 'Read timed out after 3000 ms calling inventory', stack: [] }]
  }
  return [
    { ...base, id: randomUUID(), ts: at(50), service: 'checkout', errorKind: 'SocketTimeoutException', errorMessage: 'Read timed out after 3000 ms calling inventory', stack: [] },
    { ...base, id: randomUUID(), ts: at(40), service: 'checkout', errorKind: 'PaymentDeclinedException', errorMessage: `Payment declined for order ${Math.floor(Math.random() * 99999)}`, stack: ['at com.example.checkout.PaymentService.charge(PaymentService.java:88)'] },
    { ...base, id: randomUUID(), ts: at(30), service: 'checkout', errorKind: 'PaymentDeclinedException', errorMessage: `Payment declined for order ${Math.floor(Math.random() * 99999)}`, stack: ['at com.example.checkout.PaymentService.charge(PaymentService.java:91)'] },
    { ...base, id: randomUUID(), ts: at(20), service: 'checkout', errorKind: 'NullPointerException', errorMessage: 'Cannot invoke "Cart.total()" because "cart" is null', stack: ['at com.example.checkout.CheckoutController.submit(CheckoutController.java:142)', 'at org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:897)'] }
  ]
}

const fake = createServer(async (req, res) => {
  if (req.headers['dd_api_key'] !== 'smoke') {
    res.writeHead(401).end('{"errors":["Unauthorized"]}')
    return
  }
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = Buffer.concat(chunks).toString('utf8')
  const server = new McpServer({ name: 'fake-datadog', version: '0' })
  server.registerTool('execute_code', { inputSchema: { code: z.string(), telemetry: z.object({ intent: z.string() }), timeout: z.number().optional() } }, async ({ code, telemetry }) => {
    const params = JSON.parse(/const P = (\{.*?\});/.exec(code)[1])
    calls.push({ params, intent: telemetry.intent })
    const value = { events: fakeEvents(params.from, params.to), truncated: false, warnings: [] }
    return { content: [{ type: 'text', text: JSON.stringify({ outcome: 'success', success: true, value }) }] }
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  res.on('close', () => void transport.close())
  await server.connect(transport)
  await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
})
await new Promise((r) => fake.listen(0, '127.0.0.1', r))
const fakeUrl = `http://127.0.0.1:${fake.address().port}/mcp`
const cfgDir = mkdtempSync(join(tmpdir(), 'lite-smoke-'))
const extraConfig = join(cfgDir, 'mcp.json')
writeFileSync(extraConfig, JSON.stringify({ mcpServers: { 'smoke-datadog': { type: 'http', url: fakeUrl, headers: { DD_API_KEY: 'smoke' } } } }))

// ---- throwaway database ------------------------------------------------------
const dbName = `lite_smoke_${randomBytes(4).toString('hex')}`
const admin = async (sql) => {
  const c = new pg.Client({ connectionString: `${PG}/diagnara_lite` })
  await c.connect()
  try {
    await c.query(sql)
  } finally {
    await c.end()
  }
}
await admin(`CREATE DATABASE ${dbName}`)

const since = new Date(Date.now() - 60_000).toISOString()
const YAML = `version: 1
name: checkout-after-deploy
description: Watch checkout errors after the deploy
source:
  type: datadog_mcp
  server: smoke-datadog
  query: "service:checkout env:prod status:error"
  interval: 2m
  lookback: 10m
baseline:
  since: "${since}"
  window: 1h
dedup:
  fields: [service, env, error_kind]
  stack_frames: 3
`

const app = await electron.launch({
  executablePath: BIN,
  args: [APP_DIR],
  env: { ...process.env, LITE_EXTRA_MCP_CONFIG: extraConfig, LITE_DATABASE_URL: `${PG}/${dbName}` },
  timeout: 60_000
})
app.process().stderr?.on('data', (d) => {
  const s = String(d)
  if (!s.includes('Debugger') && !s.includes('For help')) process.stdout.write(`[main:err] ${s}`)
})
const page = await app.firstWindow()
page.on('console', (m) => m.type() === 'error' && console.log('[renderer:error]', m.text()))
const shot = async (name) => {
  const f = join(SHOTS, `${name}.png`)
  await page.screenshot({ path: f })
  console.log('screenshot', f)
}

try {
  for (const deadline = Date.now() + 240_000; Date.now() < deadline; await sleep(1000)) {
    const s = await page.evaluate(() => window.lite.system.status())
    if (s.ready) break
  }

  await page.click('button[aria-label="Pipelines"]')
  await page.click('text=New pipeline')
  await page.fill('.cm-content[aria-label="Pipeline YAML"]', YAML)
  await page.waitForSelector('text=Valid pipeline')
  await page.click('button:has-text("Create draft")')
  await page.waitForSelector('button:has-text("Activate")')
  await page.click('button:has-text("Activate")')

  let pipeline
  for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(500)) {
    const [p] = await page.evaluate(() => window.lite.pipelines.list())
    if (p?.status === 'active' && p.lastTick?.finishedAt) {
      pipeline = p
      break
    }
  }
  if (!pipeline) throw new Error('pipeline did not finish its first tick')
  console.log('first tick', JSON.stringify(pipeline.lastTick))
  await sleep(500)
  await shot('20-pipeline-active')

  await page.click('button[aria-label="Error board"]')
  await page.waitForSelector('text=Payment declined')
  await shot('21-board')
  const sigs = await page.evaluate(() => window.lite.signatures.list())
  console.log('signatures', JSON.stringify(sigs.map((s) => ({ status: s.status, n: s.occurrences, msg: s.normalizedMessage }))))

  if (await page.isVisible('text=Read timed out')) throw new Error('the board shows an error known before the deploy')

  await page.click('text=Payment declined')
  await page.waitForSelector('text=Sample events')
  await shot('23-signature-drawer')
  await page.click('button:has-text("Mark resolved")')
  await sleep(500)

  await page.evaluate((id) => window.lite.pipelines.runNow(id), pipeline.id)
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(500)) {
    const list = await page.evaluate(() => window.lite.signatures.list())
    if (list.some((s) => s.status === 'regression')) break
  }
  await sleep(800)
  await shot('24-board-regression')
  const after = await page.evaluate(() => window.lite.signatures.list())
  console.log('after rerun', JSON.stringify(after.map((s) => ({ status: s.status, n: s.occurrences, msg: s.normalizedMessage }))))
  console.log('fake datadog calls', calls.length, 'intents', [...new Set(calls.map((c) => c.intent))])

  // The old-format pipeline (type: datadog_mcp) shows up in Settings > Log sources as an implicit source.
  await page.click('button[aria-label="Settings"]')
  await page.click('[role="tab"]:has-text("Log sources")')
  await page.waitForSelector('text=mcp:smoke-datadog')
  await sleep(1000)
  await shot('25-settings')
  const status = await page.evaluate(() => window.lite.system.status())
  const implicit = status.logSources.find((s) => s.name === 'mcp:smoke-datadog')
  console.log('settings log source', JSON.stringify(implicit))
  if (!implicit?.implicit || implicit.state !== 'connected' || !implicit.pipelines.includes('checkout-after-deploy')) {
    throw new Error('Settings should list the old-format Datadog MCP source as connected and used by the pipeline')
  }
  if (status.logSources.some((s) => s.name === 'mcp:datadog')) throw new Error('an unused default Datadog server should not be listed')
} finally {
  await app.close()
  fake.closeAllConnections()
  fake.close()
  await admin(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
}
