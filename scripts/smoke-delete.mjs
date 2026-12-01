// Smoke test of deleting runs, against the built app with a throwaway database. No Claude calls:
// the runs are inserted directly. Usage: npm run smoke:delete
import { randomUUID } from 'node:crypto'
import { checks, launchApp, sleep, throwawayDatabase } from './smoke-lib.mjs'

const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({ LITE_DATABASE_URL: db.url })
const { check, finish } = checks()
const days = (n) => new Date(Date.now() - n * 86_400_000).toISOString()

try {
  const runs = {
    recent: { id: randomUUID(), name: 'chat · recent', status: 'completed', ended: days(0) },
    old: { id: randomUUID(), name: 'chat · ten days ago', status: 'completed', ended: days(10) },
    oldWaiting: { id: randomUUID(), name: 'chat · waiting for you', status: 'waiting_human', ended: days(10) }
  }
  for (const r of Object.values(runs)) {
    await db.query(`insert into runs (id, name, kind, status, cwd, started_at, ended_at, created_at) values ($1, $2, 'general_chat', $3, '/tmp', $4, $4, $4)`, [r.id, r.name, r.status, r.ended])
    await db.query(`insert into run_events (run_id, seq, type, payload) values ($1, 1, 'user', $2)`, [r.id, JSON.stringify({ type: 'user', message: { content: `hello from ${r.name}` } })])
  }
  await page.reload()
  await page.click('button[aria-label="Runs"]')
  await page.waitForSelector(`[data-run-id="${runs.recent.id}"]`)
  await shot('60-runs-before-delete')

  // One run, from the chat header.
  await page.click(`[data-run-id="${runs.recent.id}"]`)
  await page.click('button[title="Delete this run"]')
  await shot('61-delete-confirm')
  await page.click('button:has-text("Delete")')
  await page.waitForSelector(`[data-run-id="${runs.recent.id}"]`, { state: 'detached' })
  const left = await db.query('select count(*)::int as n from run_events where run_id = $1', [runs.recent.id])
  check(left[0].n === 0, 'deleting a run removes it from the list and its events from the database')

  // Bulk: finished runs older than 7 days. The run waiting for the engineer stays.
  await page.click('button:has-text("Clean up old runs")')
  await page.click('button:has-text("older than 7 days")')
  await page.waitForSelector('text=Deleted 1 finished run older than 7 days.')
  await sleep(300)
  await shot('62-after-cleanup')
  const remaining = (await db.query('select id from runs')).map((r) => r.id)
  check(!remaining.includes(runs.old.id), 'clean up deleted the finished run older than 7 days')
  check(remaining.includes(runs.oldWaiting.id), 'clean up kept the old run that is still waiting for the engineer')

  // Several at once: select mode, click one, shift+click for a range, delete after confirming.
  const batch = ['one', 'two', 'three', 'four'].map((n, i) => ({ id: randomUUID(), name: `chat · batch ${n}`, ended: new Date(Date.now() - (i + 1) * 60_000).toISOString() }))
  for (const r of batch) {
    await db.query(`insert into runs (id, name, kind, status, cwd, started_at, ended_at, created_at) values ($1, $2, 'general_chat', 'completed', '/tmp', $3, $3, $3)`, [r.id, r.name, r.ended])
  }
  await page.reload()
  await page.click('button[aria-label="Runs"]')
  await page.waitForSelector(`[data-run-id="${batch[3].id}"]`)
  await page.click('button[title="Select runs to delete"]')
  await page.click(`[data-run-id="${batch[0].id}"]`)
  await page.click(`[data-run-id="${batch[2].id}"]`, { modifiers: ['Shift'] })
  await page.waitForSelector('text=3 selected')
  await shot('63-multi-select')
  await page.click('button[title="Delete the selected runs"]')
  await page.click('button:has-text("Delete 3")')
  await page.waitForSelector(`[data-run-id="${batch[0].id}"]`, { state: 'detached' })
  await sleep(300)
  await shot('64-after-multi-delete')
  const afterBatch = (await db.query('select id from runs')).map((r) => r.id)
  check(batch.slice(0, 3).every((r) => !afterBatch.includes(r.id)), 'deleting the selected runs removes all three')
  check(afterBatch.includes(batch[3].id), 'the run outside the selection stays')
  check(await page.isVisible('button[title="Select runs to delete"]'), 'selection mode ends after a full delete')
} finally {
  await app.close()
  await db.drop()
}
finish()
