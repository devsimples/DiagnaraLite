// Real Datadog check of the poll path (spec 002, story 004), with no Claude session: the pipelines have no
// `investigation` block, so nothing is ever investigated. Uses the engineer's catalog.yaml and secrets (the Datadog
// MCP sign-in, and the datadog-us1 keys when they exist) with a throwaway database and its own ports.
// Reads only: dry runs and one real tick per pipeline. Prints counts and normalized messages, never keys.
// Usage: npm run build && node scripts/datadog-real-check.mjs [query]
import { checks, launchApp, sleep, throwawayDatabase, waitFor } from './smoke-lib.mjs'

const QUERY = process.argv[2] ?? 'service:orders-api env:prod status:error'
const WINDOW = 30 * 60_000

const yaml = (name, source) => `version: 1
name: ${name}
description: Real Datadog check, watch only
${source}
  query: "${QUERY}"
  interval: 30m
  lookback: 15m
dedup:
  fields: [service, env, logger]
  stack_frames: 3
`

const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({ LITE_DATABASE_URL: db.url })
const { check, finish } = checks()
const lite = (fn, arg) => page.evaluate(fn, arg)
const noRuns = async (when) => {
  const runs = await lite(() => window.lite.runs.list())
  check(runs.length === 0, `no Claude session ${when} (${runs.length} runs)`)
}

const summary = (r) =>
  `${r.eventsFetched} logs in ${Math.round((Date.parse(r.to) - Date.parse(r.from)) / 60_000)} min, ${r.newSignatures} distinct errors${r.truncated ? ' (truncated)' : ''}${
    r.warnings.length ? `, warnings: ${r.warnings.join('; ')}` : ''
  }`

try {
  const status = await lite(() => window.lite.system.status())
  for (const s of status.logSources) console.log(`log source ${s.name}: ${s.state}${s.detail ? ` (${s.detail})` : ''}`)
  const rest = status.logSources.find((s) => s.name === 'datadog-us1')
  const restReady = rest && rest.state !== 'missing_keys'

  // 1. Datadog MCP sign-in path, the old format: the only one with credentials today.
  const mcp = await lite((y) => window.lite.pipelines.create(y), yaml('real-check-mcp', 'source:\n  type: datadog_mcp\n  server: datadog'))
  const mcpDry = await lite((id) => window.lite.pipelines.dryRun(id), mcp.id).catch((e) => ({ error: String(e) }))
  if (mcpDry.error) {
    check(false, `dry run through the Datadog MCP sign-in: ${mcpDry.error}`)
  } else {
    check(mcpDry.eventsFetched >= 0, `dry run through the Datadog MCP sign-in: ${summary(mcpDry)}`)
    for (const s of mcpDry.samples) console.log(`   ${s.occurrences}x [${s.known ?? 'new'}] ${s.normalizedMessage.slice(0, 110)}${s.stackFrames ? '' : '  (no stack)'}`)
    const sigs = await lite(() => window.lite.signatures.list())
    check(sigs.length === 0, `the dry run saved no signature (${sigs.length})`)
  }
  const review = await lite((id) => window.lite.pipelines.review(id), mcp.id)
  console.log('review card lines:\n' + review.lines.map((l) => `   - ${l}`).join('\n'))
  await noRuns('after the dry run')

  // 2. The REST path, only when datadog-us1 has both keys.
  let restDry
  if (restReady) {
    const r = await lite((y) => window.lite.pipelines.create(y), yaml('real-check-rest', 'source:\n  connection: datadog-us1'))
    restDry = await lite((id) => window.lite.pipelines.dryRun(id), r.id).catch((e) => ({ error: String(e) }))
    check(!restDry.error, `dry run through the REST API (datadog-us1): ${restDry.error ?? summary(restDry)}`)
    if (!restDry.error && !mcpDry.error) {
      const a = new Set(mcpDry.samples.map((s) => s.normalizedMessage))
      const shared = restDry.samples.filter((s) => a.has(s.normalizedMessage)).length
      console.log(`top errors in common between MCP and REST: ${shared} of ${restDry.samples.length}`)
    }
  } else {
    console.log('REST path skipped: datadog-us1 has no keys yet. Add them in Settings > Log sources and run this again.')
  }

  // 3. One real tick of the MCP pipeline, then the board.
  if (!mcpDry.error) {
    await lite((id) => window.lite.pipelines.activate(id), mcp.id)
    const tick = await waitFor(async () => {
      const [t] = await lite((id) => window.lite.pipelines.ticks(id), mcp.id)
      return t?.finishedAt ? t : undefined
    }, 180_000, 1000)
    check(Boolean(tick) && !tick.error, `a real tick finished: ${tick ? `${tick.eventsFetched} logs, ${tick.newSignatures} new signatures${tick.error ? `, error: ${tick.error}` : ''}` : 'timed out'}`)
    const sigs = await lite(() => window.lite.signatures.list())
    check(sigs.length === (tick?.newSignatures ?? -1), `the board has the tick's signatures (${sigs.length})`)
    await lite((id) => window.lite.pipelines.pause(id), mcp.id)
    await page.click('button[aria-label="Error board"]')
    await sleep(1500)
    await shot('98-real-datadog-board')
  }
  await noRuns('after the real tick')
} finally {
  await app.close()
  await db.drop()
}
finish()
