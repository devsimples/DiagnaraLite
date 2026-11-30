// Stores a Datadog personal access token for a log source through the app itself: encrypted in secrets.json and
// `auth: pat` in catalog.yaml, the same path as Settings > Log sources. The token comes from the LITE_DD_PAT
// environment variable and is never printed or written in plain text. Runs a separate app instance with a
// throwaway database, so the engineer's open app is not touched.
// Usage: LITE_DD_PAT=... node scripts/save-log-source-token.mjs [name] [site]
import { launchApp, throwawayDatabase } from './smoke-lib.mjs'

const token = process.env.LITE_DD_PAT
if (!token) {
  console.error('set LITE_DD_PAT')
  process.exit(2)
}
const name = process.argv[2] ?? 'datadog-us1'
const site = process.argv[3] ?? 'US1'

const db = await throwawayDatabase()
const env = { ...process.env, LITE_DATABASE_URL: db.url }
delete env.LITE_DD_PAT
const { app, page } = await launchApp(env)
try {
  const current = (await page.evaluate(() => window.lite.system.status())).logSources.find((s) => s.name === name)
  const entry = { provider: 'datadog', auth: 'pat', site, ...(current?.entry.description ? { description: current.entry.description } : {}) }
  await page.evaluate(({ input, isNew }) => window.lite.logSources.save(input, isNew), { input: { name, entry, secrets: { pat: token } }, isNew: !current })
  const result = await page.evaluate((n) => window.lite.logSources.test(n), name)
  console.log(`${name}: ${result.state} · ${result.detail}`)
  process.exitCode = result.state === 'connected' ? 0 : 1
} finally {
  await app.close()
  await db.drop()
}
