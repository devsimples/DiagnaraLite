// Real Datadog check: signs in (the engineer approves in the browser), runs one read-only poll and pauses the pipeline.
// Usage: npm run build && node scripts/datadog-check.mjs [query]
import { _electron as electron } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const APP_DIR = resolve(import.meta.dirname, '..')
const SHOTS = process.env.SCREENSHOT_DIR ?? '/tmp/diagnara-lite-shots'
mkdirSync(SHOTS, { recursive: true })
const BIN = join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const QUERY = process.argv[2] ?? 'service:billing-api env:prod status:error'
const NAME = 'datadog-check'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await electron.launch({ executablePath: BIN, args: [APP_DIR], timeout: 60_000 })
app.process().stderr?.on('data', (d) => {
  const s = String(d)
  if (!s.includes('Debugger') && !s.includes('For help')) process.stdout.write(`[main:err] ${s}`)
})
const page = await app.firstWindow()
const shot = async (name) => {
  const f = join(SHOTS, `${name}.png`)
  await page.screenshot({ path: f })
  console.log('screenshot', f)
}
const status = () => page.evaluate(() => window.lite.system.status())

try {
  let s
  for (const deadline = Date.now() + 240_000; Date.now() < deadline; await sleep(1000)) {
    s = await status()
    if (s.ready && s.datadog.state !== 'pending') break
  }
  console.log('datadog before', JSON.stringify(s.datadog))

  if (s.datadog.needsLogin) {
    await page.click('button[aria-label="Settings"]')
    await page.click('button:has-text("Sign in")')
    console.log('browser opened for the Datadog consent; waiting up to 10 minutes for the approval')
    for (const deadline = Date.now() + 600_000; Date.now() < deadline; await sleep(2000)) {
      s = await status()
      if (s.datadog.state === 'ok') break
    }
    console.log('datadog after', JSON.stringify(s.datadog))
    await shot('30-settings-after-signin')
    if (s.datadog.state !== 'ok') throw new Error('Datadog sign-in did not complete')
  }

  const yaml = `version: 1
name: ${NAME}
description: Read-only check of the real Datadog poll
source:
  type: datadog_mcp
  server: datadog
  query: "${QUERY}"
  interval: 5m
  lookback: 15m
`
  let pipeline = (await page.evaluate(() => window.lite.pipelines.list())).find((p) => p.name === NAME)
  pipeline = pipeline
    ? await page.evaluate(([id, y]) => window.lite.pipelines.update(id, y), [pipeline.id, yaml])
    : await page.evaluate((y) => window.lite.pipelines.create(y), yaml)
  const lastBefore = pipeline.lastTick?.id
  await page.evaluate((id) => window.lite.pipelines.activate(id), pipeline.id)

  let tick
  for (const deadline = Date.now() + 180_000; Date.now() < deadline; await sleep(1000)) {
    const p = (await page.evaluate(() => window.lite.pipelines.list())).find((x) => x.id === pipeline.id)
    if (p?.lastTick && p.lastTick.id !== lastBefore && p.lastTick.finishedAt) {
      tick = p.lastTick
      break
    }
  }
  await page.evaluate((id) => window.lite.pipelines.pause(id), pipeline.id)
  console.log('tick', JSON.stringify(tick))
  if (!tick) throw new Error('the real poll did not finish')

  const sigs = await page.evaluate(() => window.lite.signatures.list())
  const mine = sigs.filter((x) => x.firstPipelineId === pipeline.id)
  console.log('signatures from this pipeline', mine.length, 'occurrences', mine.reduce((n, x) => n + x.occurrences, 0))
  console.log('services', [...new Set(mine.map((x) => x.service))].join(', '))
  await page.click('button[aria-label="Error board"]')
  await sleep(1500)
  await shot('31-board-real-datadog')
  await page.click('button[aria-label="Pipelines"]')
  await page.click(`[data-pipeline-id="${pipeline.id}"]`)
  await sleep(800)
  await shot('32-pipeline-real-datadog')
} finally {
  await app.close()
}
