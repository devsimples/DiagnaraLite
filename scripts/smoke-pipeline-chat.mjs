// Smoke test of the review card of the general chat (story 004) against the built app, a fake Datadog REST API and a
// throwaway database, catalog and secrets file. The chat turn with pipeline_create is written to the database the way
// Claude's session would leave it, so no Claude session starts and no tokens are spent.
// Usage: npm run smoke:pipeline-chat
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checks, launchApp, sleep, throwawayDatabase, waitFor } from './smoke-lib.mjs'

let searches = 0
const fake = createServer(async (req, res) => {
  for await (const _ of req);
  const send = (status, value) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  if (req.url === '/api/v1/validate') return send(200, { valid: true })
  searches++
  const ts = new Date(Date.now() - 60_000).toISOString()
  const log = (id, message, stack) => ({
    id,
    attributes: { timestamp: ts, service: 'checkout', status: 'error', message, tags: ['env:prod'], attributes: { error: { kind: 'java.lang.IllegalStateException', message, stack } } }
  })
  send(200, {
    data: [log('a1', 'Cart 11 is empty', 'ISE\n\tat com.acme.Cart.total(Cart.java:42)'), log('a2', 'Cart 12 is empty', 'ISE\n\tat com.acme.Cart.total(Cart.java:42)'), log('a3', 'Coupon expired', '')],
    meta: { page: {} }
  })
})
await new Promise((r) => fake.listen(0, '127.0.0.1', r))

const dir = mkdtempSync(join(tmpdir(), 'lite-smoke-chatcard-'))
const catalogFile = join(dir, 'catalog.yaml')
writeFileSync(catalogFile, 'apps: {}\n')
const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({
  LITE_DATABASE_URL: db.url,
  LITE_CATALOG_FILE: catalogFile,
  LITE_SECRETS_FILE: join(dir, 'secrets.json'),
  LITE_DATADOG_API_URL: `http://127.0.0.1:${fake.address().port}`
})
const { check, finish } = checks()

const YAML = `version: 1
name: checkout-watch
description: New checkout errors after the deploy
source:
  connection: datadog-us1
  query: "service:checkout env:prod status:error"
  interval: 5m
  lookback: 30m
`

try {
  await page.evaluate(() =>
    window.lite.logSources.save({ name: 'datadog-us1', entry: { provider: 'datadog', auth: 'api_keys', site: 'US1' }, secrets: { api_key: 'smoke-a', app_key: 'smoke-b' } }, true)
  )
  const created = await page.evaluate((yaml) => window.lite.pipelines.create(yaml), YAML)

  // The general chat turn: Claude called pipeline_create and got the draft back.
  const runId = randomUUID()
  const toolUseId = 'toolu_smoke_1'
  await db.query(`insert into runs (id, name, kind, status, cwd, session_created) values ($1, $2, 'general_chat', 'completed', $3, true)`, [runId, 'General chat · smoke', dir])
  const events = [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'I created the pipeline for the checkout service.' }, { type: 'tool_use', id: toolUseId, name: 'mcp__diagnara-lite__pipeline_create', input: { yaml: YAML } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: JSON.stringify({ id: created.id, name: created.name, status: 'draft' }) }] }] } }
  ]
  for (const [seq, payload] of events.entries()) {
    await db.query('insert into run_events (run_id, seq, type, payload) values ($1, $2, $3, $4)', [runId, seq + 1, payload.type, JSON.stringify(payload)])
  }
  await page.reload()
  await waitFor(async () => (await page.evaluate(() => window.lite.system.status())).ready, 60_000, 500)

  await page.click('button[aria-label="Runs"]')
  await page.click(`button[data-run-id="${runId}"]`)
  const card = page.getByRole('region', { name: 'Pipeline checkout-watch' })
  await card.waitFor()
  check(true, 'the chat shows a review card under pipeline_create')
  const lines = await card.getByRole('list', { name: 'What this pipeline does' }).innerText()
  check(lines.includes('Reads logs from datadog-us1 (Datadog US1, without Claude) every 5 min'), 'the card says where the pipeline reads from, in plain language')
  check(lines.includes('Only watches'), 'the card says a pipeline without investigation opens no Claude session')
  check((await card.textContent())?.includes('Not tested yet'), 'the card starts without a test')
  await shot('95-chat-pipeline-card')

  await card.getByRole('button', { name: 'Test without Claude' }).click()
  await card.locator('text=already known').waitFor()
  const tested = await card.getByLabel('Last test').innerText()
  check(/3 error logs, 2 new errors, 0 already known/.test(tested), `the test reads the window and groups it like the poll (${tested.split('\n')[0]})`)
  check(tested.includes('no stack'), 'the test flags errors that come without a stack')
  const sigs = await page.evaluate(() => window.lite.signatures.list())
  check(sigs.length === 0, `the test saves no signature (${sigs.length})`)
  const runs = await page.evaluate(() => window.lite.runs.list())
  check(runs.length === 1, `the test starts no Claude session (${runs.length} runs, the chat only)`)
  await shot('96-chat-pipeline-tested')

  await card.getByRole('button', { name: 'Activate' }).click()
  await card.locator('text=active').first().waitFor()
  const status = await waitFor(async () => (await page.evaluate(() => window.lite.pipelines.list())).find((p) => p.name === 'checkout-watch')?.status === 'active', 10_000, 300)
  check(status, 'Activate in the card activates the pipeline')
  check(await card.getByRole('button', { name: 'Active' }).isDisabled(), 'the card shows it as active and cannot activate it twice')
  const board = await waitFor(async () => {
    const list = await page.evaluate(() => window.lite.signatures.list())
    return list.length > 0 ? list : undefined
  }, 15_000, 500)
  check(Boolean(board), 'after activation the poll brings the errors to the board')
  await shot('97-chat-pipeline-active')
  console.log('fake datadog searches', searches)
} finally {
  await app.close()
  await db.drop()
  fake.close()
}
finish()
