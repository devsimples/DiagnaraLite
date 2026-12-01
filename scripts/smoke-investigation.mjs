// Smoke test of slice 5 against the built app: a fake Datadog MCP server, a throwaway database and the real
// Claude Code on Haiku. Three new errors are investigated one at a time and each verdict lands on the board.
// Usage: npm run smoke:investigation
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
const VERDICT_STATUSES = ['triaged', 'ticketed', 'not_a_bug', 'duplicate']

// ---- fake Datadog MCP server: the same three errors on every poll -------------
const fakeEvents = (to) => {
  const end = new Date(to).getTime()
  const at = (s) => new Date(end - s * 1000).toISOString()
  const base = { env: 'prod', status: 'error', traceId: null, logger: 'com.example.checkout.Api', service: 'checkout' }
  return [
    { ...base, id: randomUUID(), ts: at(50), errorKind: 'SocketTimeoutException', errorMessage: 'Read timed out after 3000 ms calling inventory', stack: [] },
    { ...base, id: randomUUID(), ts: at(40), errorKind: 'PaymentDeclinedException', errorMessage: `Payment declined for order ${Math.floor(Math.random() * 99999)}: card expired`, stack: ['at com.example.checkout.PaymentService.charge(PaymentService.java:88)'] },
    { ...base, id: randomUUID(), ts: at(20), errorKind: 'NullPointerException', errorMessage: 'Cannot invoke "Cart.total()" because "cart" is null', stack: ['at com.example.checkout.CheckoutController.submit(CheckoutController.java:142)'] }
  ]
}

const fake = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = Buffer.concat(chunks).toString('utf8')
  const server = new McpServer({ name: 'fake-datadog', version: '0' })
  server.registerTool('execute_code', { inputSchema: { code: z.string(), telemetry: z.object({ intent: z.string() }), timeout: z.number().optional() } }, async ({ code }) => {
    const params = JSON.parse(/const P = (\{.*?\});/.exec(code)[1])
    const value = { events: fakeEvents(params.to), truncated: false, warnings: [] }
    return { content: [{ type: 'text', text: JSON.stringify({ outcome: 'success', success: true, value }) }] }
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  res.on('close', () => void transport.close())
  await server.connect(transport)
  await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
})
await new Promise((r) => fake.listen(0, '127.0.0.1', r))
const cfgDir = mkdtempSync(join(tmpdir(), 'lite-smoke-'))
const extraConfig = join(cfgDir, 'mcp.json')
writeFileSync(extraConfig, JSON.stringify({ mcpServers: { 'smoke-datadog': { type: 'http', url: `http://127.0.0.1:${fake.address().port}/mcp`, headers: { DD_API_KEY: 'smoke' } } } }))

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

const YAML = `version: 1
name: checkout-investigation-smoke
source:
  type: datadog_mcp
  server: smoke-datadog
  query: "service:checkout env:prod status:error"
  interval: 30m
  lookback: 10m
investigation:
  prompt: |
    This is a test of the investigation flow with made-up errors. Do not call any tool and do not read files.
    Judge only from the error details below and return the structured verdict right away.
  model: haiku
  max_turns: 4
  max_budget_usd: 0.5
  auto: true
limits:
  max_new_signatures_per_tick: 2
`

const app = await electron.launch({
  executablePath: BIN,
  args: [APP_DIR],
  env: { ...process.env, LITE_EXTRA_MCP_CONFIG: extraConfig, LITE_DATABASE_URL: `${PG}/${dbName}`, LITE_MAX_INVESTIGATIONS: '1' },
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
const failures = []
const check = (ok, label) => {
  console.log(ok ? 'PASS' : 'FAIL', label)
  if (!ok) failures.push(label)
}

try {
  for (const deadline = Date.now() + 240_000; Date.now() < deadline; await sleep(1000)) {
    if ((await page.evaluate(() => window.lite.system.status())).ready) break
  }
  const created = await page.evaluate((y) => window.lite.pipelines.create(y), YAML)
  await page.evaluate((id) => window.lite.pipelines.activate(id), created.id)

  // One investigation at a time: right after the tick, one runs and two wait.
  let runs = []
  for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(500)) {
    runs = (await page.evaluate(() => window.lite.runs.list())).filter((r) => r.kind === 'investigation')
    if (runs.length === 3) break
  }
  check(runs.length === 3, `three investigation runs were queued (got ${runs.length})`)
  check(runs.filter((r) => r.status === 'running').length <= 1, 'at most one investigation runs at a time')
  await page.click('button[aria-label="Error board"]')
  await sleep(800)
  await shot('40-board-investigating')

  let sigs = []
  for (const deadline = Date.now() + 420_000; Date.now() < deadline; await sleep(3000)) {
    sigs = await page.evaluate(() => window.lite.signatures.list())
    const done = sigs.filter((s) => VERDICT_STATUSES.includes(s.status) || s.status === 'new').length
    if (sigs.length === 3 && done === 3) break
  }
  runs = (await page.evaluate(() => window.lite.runs.list())).filter((r) => r.kind === 'investigation')
  console.log('runs', JSON.stringify(runs.map((r) => ({ status: r.status, turns: r.turns, cost: r.costUsd, verdict: r.verdict?.verdict, error: r.error }))))
  console.log('signatures', JSON.stringify(sigs.map((s) => ({ status: s.status, verdict: s.verdict?.verdict, severity: s.verdict?.severity, title: s.verdict?.title }))))
  check(sigs.every((s) => VERDICT_STATUSES.includes(s.status) && s.verdict), 'every signature got a verdict and left New/Investigating')
  check(runs.every((r) => r.status === 'completed'), 'every run completed')

  const first = runs.at(-1)
  const events = await page.evaluate((id) => window.lite.runs.events(id), first.id)
  const init = events.map((e) => e.payload).find((p) => p.type === 'system' && p.subtype === 'init')
  console.log('init', JSON.stringify({ permissionMode: init?.permissionMode, cwd: init?.cwd, model: init?.model, lite: init?.mcp_servers?.find((m) => m.name === 'diagnara-lite') }))
  check(init?.permissionMode === 'manual' || init?.permissionMode === 'default', `the run used an explicit permission mode (${init?.permissionMode})`)
  check(/^checkout-investigation-smoke · /.test(first.name), `run named after the pipeline (${first.name})`)

  await page.reload()
  await page.click('button[aria-label="Error board"]')
  await sleep(1000)
  await shot('41-board-verdicts')
  await page.locator('section button.block').first().click()
  await page.waitForSelector('text=Probable cause')
  await shot('42-drawer-verdict')
  await page.click('button:has-text("Open investigation")')
  await page.waitForSelector('text=Probable cause')
  await sleep(800)
  await shot('43-run-verdict')
} finally {
  await app.close()
  fake.close()
  await admin(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
}
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
