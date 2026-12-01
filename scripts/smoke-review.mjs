// Smoke test of scheduled reviews (ADR 0011) against the built app: a fake Datadog REST API, a fake `claude`
// program that returns a fixed review result, and a throwaway database. No quota, no real Datadog calls.
// Usage: npm run smoke:review
import { createServer } from 'node:http'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checks, launchApp, sleep, throwawayDatabase, waitFor } from './smoke-lib.mjs'

const dir = mkdtempSync(join(tmpdir(), 'lite-smoke-review-'))
const NAME = `smoke-review-${Date.now().toString(36)}`

// ---- fake Datadog REST API ---------------------------------------------------
const calls = []
const datadog = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const url = new URL(req.url ?? '/', 'http://x')
  calls.push(`${req.method} ${url.pathname}`)
  const send = (body) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (url.pathname === '/api/v1/validate') return send({ valid: true })
  if (url.pathname === '/api/v2/logs/events/search') return send({ data: [], meta: {} })
  if (url.pathname.startsWith('/api/v1/dashboard/')) {
    return send({
      title: 'Checkout health',
      template_variables: [{ name: 'env', prefix: 'env', default: 'prod' }],
      widgets: [{ definition: { type: 'timeseries', title: 'Checkout errors', requests: [{ q: 'sum:checkout.errors{$env}.as_count()' }] } }]
    })
  }
  if (url.pathname === '/api/v1/query') {
    // The window that ends now has five times the errors of the one before it.
    const to = Number(url.searchParams.get('to')) * 1000
    const recent = Date.now() - to < 60_000
    return send({ status: 'ok', series: [{ scope: `env:${url.searchParams.get('query')?.includes('env:stage') ? 'stage' : 'prod'}`, pointlist: [[to, recent ? 500 : 100]] }] })
  }
  if (url.pathname === '/api/v2/logs/analytics/aggregate') return send({ data: { buckets: [{ computes: { c0: 0 } }] } })
  res.writeHead(404).end('{}')
})
await new Promise((r) => datadog.listen(0, '127.0.0.1', r))

// ---- fake claude: answers --version, `mcp list` and one review session ------------
const promptLog = join(dir, 'prompts.log')
const result = {
  verdict: 'One blocker left before the release. Checkout errors went up five times in production.',
  builds: { prod: '2.4.1' },
  findings: [
    {
      id: 'cart-total-npe',
      title: 'Checkout fails with a null cart after the session expires',
      status: 'proven',
      change: 'new',
      severity: 'blocker',
      envs: ['prod'],
      evidence: {
        samples: [{ ts: new Date().toISOString(), env: 'prod', attributes: { tenant: 'acme' }, message: 'Cannot invoke "Cart.total()" because "cart" is null', trace_id: 'trace-1', link: null }],
        not_expected: 'Real users, not on the noise list, and no negative test sends an expired session',
        mechanism: { repo: 'checkout', path: 'src/CheckoutController.java', line: 142, sha: 'abc1234' },
        divergence: null,
        blast_radius: { calls: 480, tenants: 31, envs: ['prod'], prod_exposed: true },
        build: { sample_versions: ['2.4.1'], fix_version: null, fix_deployed: null }
      },
      recheck: { type: 'logs', query: 'service:checkout "because \\"cart\\" is null"', live_above: null },
      ticket: { action: 'draft', key: null, draft_markdown: 'h2. Checkout fails with a null cart\n\nSteps...' }
    },
    {
      id: 'slow-inventory-calls',
      title: 'Inventory calls got slower',
      status: 'proven',
      change: 'new',
      severity: 'should_fix',
      envs: ['prod'],
      evidence: { samples: [], not_expected: null, mechanism: null, divergence: null, blast_radius: null, build: null },
      recheck: { type: 'metric', query: 'p95:inventory.call.duration{env:prod}', live_above: 800 },
      ticket: { action: 'none', key: null, draft_markdown: null }
    }
  ],
  ruled_out: [{ title: 'Errors from the load test tenant', reason: 'Scheduled load test' }],
  proposed_noise: [{ attribute: 'tenant', value: 'loadtest-01', reason: 'Burst every hour from the load test runner' }],
  gates: [{ what: 'prod >= 2.5.0 before the new checkout flag', status: 'open' }],
  skipped: [],
  broken_queries: [],
  attachments: [{ name: 'repair/acme.sql', content: 'begin;\n-- dry run\nrollback;\n' }],
  report_markdown: '# Checkout weekly review\n\nOne blocker left before the release.'
}
const fakeClaude = join(dir, 'claude')
writeFileSync(
  fakeClaude,
  `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('2.1.400 (Claude Code)'); process.exit(0) }
if (args[0] === 'mcp') { console.log('No MCP servers configured.'); process.exit(0) }
const sessionId = args[args.indexOf('--session-id') + 1] || 'fake'
const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n')
let answered = false
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  if (answered || !buffer.includes('\\n')) return
  answered = true
  fs.appendFileSync(${JSON.stringify(promptLog)}, buffer + '\\n')
  out({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-fake-1', mcp_servers: [] })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sessionId, total_cost_usd: 0.42, num_turns: 3, structured_output: ${JSON.stringify(result)} })
})
process.stdin.on('end', () => process.exit(0))
`
)
chmodSync(fakeClaude, 0o755)

// ---- app configuration -----------------------------------------------------------
const repo = mkdtempSync(join(tmpdir(), 'lite-smoke-checkout-'))
const catalogFile = join(dir, 'catalog.yaml')
writeFileSync(catalogFile, ['log_sources:', '  datadog-smoke:', '    provider: datadog', '    site: US1', 'apps:', '  checkout:', `    repo: ${repo}`, ''].join('\n'))
const prefsFile = join(dir, 'preferences.json')
writeFileSync(prefsFile, JSON.stringify({ errorSound: { enabled: false, sound: 'Glass' }, ai: { provider: 'claude-code', commands: { 'claude-code': fakeClaude } } }))
const contextFile = join(dir, 'CONTEXT.md')
writeFileSync(contextFile, '# Smoke company\n')

const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({
  LITE_DATABASE_URL: db.url,
  LITE_CATALOG_FILE: catalogFile,
  LITE_CONTEXT_FILE: contextFile,
  LITE_PREFERENCES_FILE: prefsFile,
  LITE_SECRETS_FILE: join(dir, 'secrets.json'),
  LITE_DATADOG_API_URL: `http://127.0.0.1:${datadog.address().port}`
})
const { check, finish } = checks()
const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))

try {
  await page.evaluate(() =>
    window.lite.logSources.save({ name: 'datadog-smoke', entry: { provider: 'datadog', auth: 'api_keys', site: 'US1' }, secrets: { api_key: 'smoke-api', app_key: 'smoke-app' } }, false)
  )
  const yaml = `version: 1
kind: review
name: ${NAME}
description: Weekly release-readiness review of checkout
workspace: checkout
schedule: "0 8 * * MON"
source:
  connection: datadog-smoke
  dashboard: smk-abc-123
  envs: [prod, stage]
review:
  prompt: Weekly release-readiness review of checkout. Report only.
  max_budget_usd: 3
access:
  repos: [checkout]
`
  const validation = await page.evaluate((y) => window.lite.pipelines.validate(y), yaml)
  check(validation.ok, `the review YAML is valid (${JSON.stringify(validation.errors)})`)
  const p = await page.evaluate((y) => window.lite.pipelines.create(y), yaml)
  check(p.kind === 'review' && p.schedule === '0 8 * * MON', 'the pipeline is saved as a review with its schedule')
  await page.evaluate((id) => window.lite.pipelines.activate(id), p.id)
  const listed = (await page.evaluate(() => window.lite.pipelines.list())).find((x) => x.id === p.id)
  check(listed?.status === 'active' && listed.nextRunAt !== null, 'activating sets the next scheduled run')
  check((await page.evaluate((id) => window.lite.reviews.list(id), p.id)).length === 0, 'activating does not start a review')

  await page.evaluate((id) => window.lite.pipelines.runNow(id), p.id)
  const done = await waitFor(async () => (await page.evaluate((id) => window.lite.reviews.list(id), p.id)).find((r) => r.status === 'done' || r.status === 'failed'), 60_000, 1000)
  check(done?.status === 'done', `the first review finishes (${done?.status} ${done?.error ?? ''})`)
  check(done?.precheck?.reasons.includes('first review of this pipeline'), 'the pre-check opened it as the first review')
  check(done?.precheck?.series.some((s) => s.env === 'prod' && s.changed), 'the pre-check saw the prod series move')
  check(calls.includes('GET /api/v1/dashboard/smk-abc-123') && calls.includes('GET /api/v1/query'), 'the pre-check read the dashboard and its metric through the REST API')
  check(done?.result?.findings.find((f) => f.id === 'slow-inventory-calls')?.status === 'suspected', 'a proven finding without evidence is lowered to suspected')
  check(done?.costUsd === 0.42, 'the review shows the session cost')

  const prompt = existsSync(promptLog) ? readFileSync(promptLog, 'utf8') : ''
  check(prompt.includes('Weekly release-readiness review of checkout.') && prompt.includes('Evidence bar'), 'the session got the pipeline prompt and the evidence bar')
  check(prompt.includes('/dashboard/smk-abc-123'), 'the prompt links the dashboard')

  check(existsSync(join(done?.folder ?? '/nowhere', 'REPORT.md')), 'REPORT.md is written to the review folder')
  check(existsSync(join(done?.folder ?? '/nowhere', 'tickets', 'cart-total-npe.md')), 'the ticket draft is written')
  check(existsSync(join(done?.folder ?? '/nowhere', 'repair', 'acme.sql')), 'the attachment is written')

  const cards = (await page.evaluate(() => window.lite.signatures.list())).filter((s) => s.kind === 'finding' && s.fingerprint.startsWith(`finding:${NAME}:`))
  check(cards.length === 2, `both findings are cards on the board (${cards.length})`)
  check(cards.find((c) => c.fingerprint.endsWith('cart-total-npe'))?.status === 'new', 'the proven finding is New')
  check(cards.find((c) => c.fingerprint.endsWith('slow-inventory-calls'))?.status === 'suspected', 'the suspected finding is marked suspected')

  await page.getByRole('button', { name: 'Reviews' }).click()
  await page.getByText('One blocker left before the release.').first().waitFor({ timeout: 10_000 })
  await sleep(300)
  await shot('60-reviews-page')
  await page.getByRole('button', { name: 'Error board' }).click()
  await page.getByText('Checkout fails with a null cart after the session expires').first().waitFor({ timeout: 10_000 })
  await shot('61-board-findings')
  await page.getByRole('button', { name: 'Pipelines' }).click()
  await page.locator(`[data-pipeline-id="${p.id}"]`).click()
  await page.getByText('Recent reviews').waitFor({ timeout: 10_000 })
  await shot('62-pipeline-review')

  // Right away the next window is a few seconds long and the metric did not move: no Claude session.
  const launchedBefore = prompt.split('\n').filter(Boolean).length
  await page.evaluate((id) => window.lite.pipelines.runNow(id), p.id)
  const second = await waitFor(async () => (await page.evaluate((id) => window.lite.reviews.list(id), p.id)).find((r) => r.id !== done?.id && r.status !== 'prechecking'), 30_000, 1000)
  check(second?.status === 'skipped_no_changes', `the next review is skipped when nothing moved (${second?.status} ${second?.error ?? ''} ${JSON.stringify(second?.precheck?.reasons ?? [])})`)
  const launchedAfter = (existsSync(promptLog) ? readFileSync(promptLog, 'utf8') : '').split('\n').filter(Boolean).length
  check(launchedAfter === launchedBefore, 'no second session was opened')
} finally {
  await app.close()
  datadog.close()
  await db.drop()
  rmSync(join(userData, 'reviews', NAME), { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
  rmSync(repo, { recursive: true, force: true })
}
finish()
