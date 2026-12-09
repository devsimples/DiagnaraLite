// Smoke test of the error board's sort and filters, against the built app with a throwaway database.
// No Claude or Datadog calls: pipelines and signatures are inserted directly. Usage: npm run smoke:board
import { checks, launchApp, sleep, throwawayDatabase } from './smoke-lib.mjs'

const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({ LITE_DATABASE_URL: db.url })
const { check, finish } = checks()
const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString()

try {
  const [server] = await db.query(`insert into pipelines (name, yaml, status) values ('server-errors', 'version: 1', 'paused') returning id`)
  const [inventory] = await db.query(`insert into pipelines (name, yaml, status) values ('inventory-errors', 'version: 1', 'paused') returning id`)
  // The same error in three environments, plus one from another application.
  const sigs = [
    { msg: 'npe in checkout prod', service: 'orders-api', env: 'prod', pipeline: server.id, n: 40, first: 300, last: 2 },
    { msg: 'npe in checkout stage', service: 'orders-api', env: 'stage', pipeline: server.id, n: 900, first: 600, last: 30 },
    { msg: 'npe in checkout qa', service: 'orders-api', env: 'qa', pipeline: server.id, n: 5, first: 60, last: 10 },
    { msg: 'stock sync timeout prod', service: 'inventory-api', env: 'prod', pipeline: inventory.id, n: 120, first: 1000, last: 5 }
  ]
  for (const s of sigs) {
    await db.query(
      `insert into signatures (fingerprint, first_pipeline_id, service, env, normalized_message, occurrences, first_seen, last_seen, status)
       values ($1, $2, $3, $4, $1, $5, $6, $7, 'new')`,
      [s.msg, s.pipeline, s.service, s.env, s.n, minutesAgo(s.first), minutesAgo(s.last)]
    )
  }
  // Known before the deploy: never on the board, not even in the filter options.
  await db.query(
    `insert into signatures (fingerprint, first_pipeline_id, service, env, normalized_message, occurrences, first_seen, last_seen, status, baseline)
     values ('old noise', $1, 'legacy-service', 'dev', 'old noise', 28000, $2, $2, 'baseline', true)`,
    [server.id, minutesAgo(1)]
  )
  await page.reload()
  await page.click('button[aria-label="Error board"]')
  await page.waitForSelector('text=npe in checkout prod')

  const order = () => page.locator("section").first().locator(".font-mono").allTextContents()
  const visible = async () => (await order()).filter((t) => sigs.some((s) => s.msg === t))
  await shot('70-board-default')

  check(!(await page.isVisible('text=old noise')), 'hides errors known before the deploy')
  check(!(await page.isVisible('text=Show errors known before the deploy')), 'has no toggle for errors known before the deploy')
  const envOptions = await page.locator('label:has-text("Environment") option').allTextContents()
  const appOptions = await page.locator('label:has-text("Application") option').allTextContents()
  check(!envOptions.includes('dev') && !appOptions.includes('legacy-service'), 'leaves errors known before the deploy out of the filter options')
  check(await page.isVisible('text=4 open signatures · 4 total'), 'leaves errors known before the deploy out of the counts')

  check(JSON.stringify(await visible()) === JSON.stringify(['npe in checkout prod', 'stock sync timeout prod', 'npe in checkout qa', 'npe in checkout stage']), 'sorts by last seen, newest first, by default')

  await page.locator('label:has-text("Sort by") select').selectOption('occurrences')
  await sleep(200)
  check((await visible())[0] === 'npe in checkout stage', 'sorting by occurrences puts the most frequent first')
  await page.click('button[aria-label="Most first"]')
  await sleep(200)
  check((await visible())[0] === 'npe in checkout qa', 'flipping the direction puts the least frequent first')
  await shot('71-board-sorted-by-occurrences')

  await page.locator('label:has-text("Environment") select').selectOption('prod')
  await sleep(200)
  check(JSON.stringify((await visible()).sort()) === JSON.stringify(['npe in checkout prod', 'stock sync timeout prod']), 'filters by environment')
  await page.locator('label:has-text("Application") select').selectOption('orders-api')
  await sleep(200)
  check(JSON.stringify(await visible()) === JSON.stringify(['npe in checkout prod']), 'combines application and environment filters')
  check(await page.isVisible('text=Showing 1 of 4'), 'shows how many signatures the filters hide')
  await shot('72-board-filtered')

  await page.click('button[title="Clear filters"]')
  await page.locator('label:has-text("Pipeline") select').selectOption({ label: 'inventory-errors' })
  await sleep(200)
  check(JSON.stringify(await visible()) === JSON.stringify(['stock sync timeout prod']), 'filters by the pipeline that caught the error')

  await page.click('button[aria-label="Pipelines"]')
  await page.click('button[aria-label="Error board"]')
  await page.waitForSelector('text=Showing 1 of 4')
  check(JSON.stringify(await visible()) === JSON.stringify(['stock sync timeout prod']), 'keeps sort and filters after switching pages')
  await shot('73-board-after-page-switch')

  await page.click('button:has-text("Reset")')
  await sleep(200)
  check((await visible()).length === 4 && (await visible())[0] === 'npe in checkout prod', 'reset goes back to every signature, newest first')

  const stamp = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/
  check(stamp.test(await page.locator('section').first().locator('text=/^created /').first().textContent()), 'cards show when they were created')
  await page.click('text=npe in checkout prod')
  const created = page.locator('aside div:has(> div:text-is("Created"))')
  check(stamp.test(await created.textContent()), 'the drawer shows the date and time the card was created')
  await shot('74-board-drawer-dates')

  // Starts a real Claude session with the card's facts; it is stopped right away.
  await page.click('button:has-text("Chat about this")')
  await page.waitForSelector('text=chat · npe in checkout prod', { timeout: 15_000 })
  // The first message shows once Claude echoes it back, like any new chat.
  const seeded = await page.waitForSelector("text=Let's investigate this board card together", { timeout: 60_000 }).then(() => true, () => false)
  check(seeded, 'Chat about this opens a chat seeded with the card')
  await shot('75-board-card-chat')
  const stop = page.locator('button[title="Stop"], button[aria-label="Stop"]')
  if (await stop.count()) await stop.first().click()
} finally {
  await app.close()
  await db.drop()
}
finish()
