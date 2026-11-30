// Smoke test of Settings > Log sources (spec 002) against the built app, a fake Datadog REST API and a throwaway
// database, catalog and secrets file. Nothing leaves the machine and no Claude session starts.
// Usage: npm run smoke:log-sources
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checks, launchApp, sleep, throwawayDatabase, waitFor } from './smoke-lib.mjs'

const GOOD_API = 'smoke-api-key-1111'
const BAD_APP = 'smoke-app-key-BAD0'
const GOOD_APP = 'smoke-app-key-2222'

// Fake Datadog: the API key check, then a log search that only the good application key may run.
const requests = []
let searchAllowed = true
const fake = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  requests.push({ url: req.url, ua: req.headers['user-agent'], app: req.headers['dd-application-key'] })
  const send = (status, value) => {
    res.writeHead(status, { 'content-type': 'application/json', 'x-ratelimit-limit': '300', 'x-ratelimit-period': '3600' })
    res.end(JSON.stringify(value))
  }
  if (req.url === '/api/v1/validate') return send(req.headers['dd-api-key'] === GOOD_API ? 200 : 403, { valid: req.headers['dd-api-key'] === GOOD_API })
  if (req.headers['dd-application-key'] !== GOOD_APP || !searchAllowed) return send(403, { errors: ['Forbidden'] })
  const now = new Date(Date.now() - 30_000).toISOString()
  send(200, {
    data: [
      {
        id: `log-${requests.length}`,
        attributes: {
          timestamp: now,
          service: 'checkout',
          status: 'error',
          message: 'Cart 4411 is null',
          tags: ['env:prod'],
          attributes: { error: { kind: 'java.lang.NullPointerException', message: 'Cart 4411 is null', stack: 'NPE\n\tat com.acme.Cart.total(Cart.java:42)' } }
        }
      }
    ],
    meta: { page: {} }
  })
})
await new Promise((r) => fake.listen(0, '127.0.0.1', r))
const fakeUrl = `http://127.0.0.1:${fake.address().port}`

const dir = mkdtempSync(join(tmpdir(), 'lite-smoke-sources-'))
const catalogFile = join(dir, 'catalog.yaml')
const secretsFile = join(dir, 'secrets.json')
writeFileSync(catalogFile, '# smoke catalog\napps: {}\n')
const catalog = () => readFileSync(catalogFile, 'utf8')

const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({ LITE_DATABASE_URL: db.url, LITE_CATALOG_FILE: catalogFile, LITE_SECRETS_FILE: secretsFile, LITE_DATADOG_API_URL: fakeUrl })
const { check, finish } = checks()

try {
  await page.click('button[aria-label="Settings"]')
  await page.click('[role="tab"]:has-text("Log sources")')
  await page.waitForSelector('text=No log sources yet')
  check(true, 'the Log sources tab starts empty')
  await shot('90-log-sources-empty')

  // Add Datadog through the dialog: provider card, form, test with a refused application key, then a good one.
  await page.getByRole('button', { name: 'Add log source' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add log source' })
  await dialog.getByRole('button', { name: /Datadog/ }).click()
  await shot('91-log-sources-form')
  const nameValue = await dialog.locator('input').first().inputValue()
  check(nameValue === 'datadog-us1', `the name is suggested from provider and site (${nameValue})`)
  await dialog.getByLabel('API key', { exact: true }).fill(GOOD_API)
  await dialog.getByLabel('Application key', { exact: true }).fill(BAD_APP)
  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await dialog.locator('text=Missing permission').waitFor()
  check((await dialog.textContent())?.includes('logs_read_data'), 'a refused application key points to the logs_read_data scope')
  await shot('92-log-sources-missing-permission')
  await dialog.getByLabel('Application key', { exact: true }).fill(GOOD_APP)
  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await dialog.locator('text=Search limit: 300 requests per 3600 s').waitFor()
  check(true, 'a good pair of keys tests as connected and shows the search limit')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await dialog.waitFor({ state: 'detached' })

  const row = page.locator('li', { has: page.locator('span.font-mono', { hasText: /^datadog-us1$/ }) })
  await row.waitFor()
  check(/provider: datadog/.test(catalog()) && /site: US1/.test(catalog()) && catalog().includes('# smoke catalog'), 'Save writes the entry to catalog.yaml and keeps comments')
  const files = catalog() + (existsSync(secretsFile) ? readFileSync(secretsFile, 'utf8') : '')
  check(![GOOD_API, GOOD_APP].some((k) => files.includes(k)), 'no key appears in plain text in catalog.yaml or the secrets file')
  check(existsSync(secretsFile) && readFileSync(secretsFile, 'utf8').includes('log-source:datadog-us1:app_key'), 'the keys are stored encrypted in the throwaway secrets file')
  check((await row.textContent())?.includes('••••2222'), 'the row shows only the last four characters of the key')
  await row.locator('text=Connected').waitFor()
  check(true, 'Save tests the source right away, so the row shows Connected')
  const shownKeys = JSON.stringify(await page.evaluate(() => window.lite.system.status()))
  check(![GOOD_API, GOOD_APP].some((k) => shownKeys.includes(k)), 'the status sent to the window never carries a key')
  await shot('93-log-sources-saved')

  // A pipeline reads through it, with no MCP server involved.
  const created = await page.evaluate(
    (yaml) => window.lite.pipelines.create(yaml),
    `version: 1
name: checkout-rest
source:
  connection: datadog-us1
  query: "service:checkout status:error"
  interval: 2m
  lookback: 10m
`
  )
  await page.evaluate((id) => window.lite.pipelines.activate(id), created.id)
  const sigs = await waitFor(async () => {
    const list = await page.evaluate(() => window.lite.signatures.list())
    return list.some((s) => s.normalizedMessage.startsWith('Cart')) ? list : undefined
  }, 20_000, 500)
  check(Boolean(sigs), 'the pipeline polls through the REST source and the error reaches the board')
  check(requests.every((r) => r.ua?.startsWith('log-poller/')), `every request uses the neutral user agent (${[...new Set(requests.map((r) => r.ua))].join(', ')})`)
  const runs = await page.evaluate(() => window.lite.runs.list())
  check(runs.length === 0, `polling started no Claude session (${runs.length} runs)`)

  await page.waitForSelector('li >> text=checkout-rest')
  check(await row.getByRole('button', { name: 'Remove' }).isDisabled(), 'Remove is disabled while a pipeline uses the source')

  // The key is revoked: one failed tick, then the source is skipped until it is tested again.
  searchAllowed = false
  await page.evaluate((id) => window.lite.pipelines.runNow(id), created.id)
  await row.locator('text=Missing permission').waitFor({ timeout: 15_000 })
  check(true, 'a refused key marks the source as Missing permission')
  const before = requests.length
  await page.evaluate((id) => window.lite.pipelines.runNow(id), created.id)
  await sleep(1500)
  check(requests.length === before, `the next tick does not call Datadog while the key is refused (${requests.length - before} calls)`)
  await page.click('button[aria-label="Error board"]')
  const banner = page.getByRole('alert')
  await banner.waitFor()
  check((await banner.textContent())?.includes('Pipelines cannot read logs from datadog-us1'), 'a banner on every page names the source')
  await shot('94-log-sources-banner')
  await banner.getByRole('button', { name: 'Open Settings' }).click()
  await row.waitFor()
  check(true, 'the banner opens the Log sources tab')

  searchAllowed = true
  await row.getByRole('button', { name: 'Test' }).click()
  await row.locator('text=Connected').waitFor()
  check(true, 'testing again clears the block')

  // Without pipelines the source can be removed, with its keys.
  await page.evaluate((id) => window.lite.pipelines.remove(id), created.id)
  await sleep(500)
  page.once('dialog', (d) => void d.accept())
  await row.getByRole('button', { name: 'Remove' }).click()
  await row.waitFor({ state: 'detached' })
  check(!catalog().includes('datadog-us1'), 'Remove takes the entry out of catalog.yaml')
  check(!readFileSync(secretsFile, 'utf8').includes('log-source:datadog-us1'), 'Remove deletes the stored keys')
} finally {
  await app.close()
  await db.drop()
  fake.close()
}
finish()
