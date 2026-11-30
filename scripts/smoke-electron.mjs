// Smoke tests of the built app against the real Claude Code. Uses the haiku model; costs a few cents at most.
// Usage: npm run build && node scripts/smoke-electron.mjs [chat|human]
import { _electron as electron } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const APP_DIR = resolve(import.meta.dirname, '..')
const SHOTS = process.env.SCREENSHOT_DIR ?? '/tmp/diagnara-lite-shots'
mkdirSync(SHOTS, { recursive: true })
const BIN = join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const scenario = process.argv[2] ?? 'chat'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function launch() {
  const app = await electron.launch({ executablePath: BIN, args: [APP_DIR], timeout: 60_000 })
  app.process().stderr?.on('data', (d) => {
    const s = String(d)
    if (!s.includes('Debugger') && !s.includes('For help')) process.stdout.write(`[main:err] ${s}`)
  })
  const page = await app.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[renderer:error]', m.text())
  })
  let status = null
  for (const deadline = Date.now() + 240_000; Date.now() < deadline; await sleep(1000)) {
    const s = await page.evaluate(() => window.lite.system.status())
    if (s.ready || [s.ai, s.docker, s.database, s.liteMcp].some((c) => c.state === 'error')) {
      status = s
      break
    }
  }
  if (!status) throw new Error('environment did not settle in time')
  console.log('status', JSON.stringify({ ready: status.ready, ai: status.ai.detail, db: status.database.detail, mcp: status.liteMcp.detail }))
  if (!status.ready) throw new Error('environment not ready')
  const shot = async (name) => {
    const f = join(SHOTS, `${name}.png`)
    await page.screenshot({ path: f })
    console.log('screenshot', f)
  }
  return { app, page, shot }
}

const runStatus = (page, id) => page.evaluate((runId) => window.lite.runs.get(runId).then((r) => r?.status), id)

async function waitStatus(page, id, wanted, timeout = 120_000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await sleep(1000)) {
    const s = await runStatus(page, id)
    if (wanted.includes(s)) return s
  }
  throw new Error(`run ${id} did not reach ${wanted} (last: ${await runStatus(page, id)})`)
}

async function waitText(page, text, timeout = 120_000) {
  await page.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), text, { timeout })
}

const composer = 'footer textarea'

async function startChat(page, prompt) {
  await page.click('button[aria-label="Runs"]')
  await page.click('text=New conversation')
  await page.fill('textarea[placeholder^="e.g."]', prompt)
  await page.click('button[aria-haspopup="dialog"]')
  await page.click('[role="dialog"] button:has-text("Haiku")')
  await page.keyboard.press('Escape')
  await page.click('button[aria-label="Send"]')
  await page.waitForSelector(composer)
  return page.evaluate(() => window.lite.runs.list().then((l) => l[0].id))
}

async function say(page, text) {
  await page.fill(composer, text)
  await page.keyboard.press('Enter')
}

if (scenario === 'chat') {
  const { app, page, shot } = await launch()
  try {
    await page.click('button[aria-label="Settings"]')
    await page.waitForSelector('text=Local MCP server')
    await shot('01-settings')
    const id = await startChat(page, 'Reply only with: hello from the app')
    await waitStatus(page, id, ['completed'])
    await shot('02-first-reply')
    await say(page, 'Now reply only: second message ok')
    await waitText(page, 'Turn completed · 1 turn · US$')
    await waitStatus(page, id, ['completed'])
    await shot('03-follow-up')
    console.log('--- chat ---\n' + (await page.innerText('section')).slice(0, 1500))
  } finally {
    await app.close()
  }
}

if (scenario === 'human') {
  let id
  {
    const { app, page, shot } = await launch()
    try {
      id = await startChat(
        page,
        'Help flow test. Use the request_human tool now to ask me which environment you should investigate. ' +
          'When I answer, reply only: environment received: <the answer>.'
      )
      await waitStatus(page, id, ['waiting_human'])
      await page.waitForSelector('text=Claude asked for your input')
      await shot('10-waiting-human')
      await say(page, 'staging')
      await waitText(page, 'environment received: staging')
      await waitStatus(page, id, ['completed'])
      await shot('11-answered')
    } finally {
      await app.close()
    }
  }
  {
    const { app, page, shot } = await launch()
    try {
      await page.click('button[aria-label="Runs"]')
      await page.click(`[data-run-id="${id}"]`)
      await page.waitForSelector(composer)
      await say(page, 'Which environment did I answer before? Reply only the name, in uppercase.')
      await waitStatus(page, id, ['running'], 30_000)
      await waitStatus(page, id, ['completed'])
      await sleep(500)
      await shot('12-resumed-after-restart')
      console.log('--- chat ---\n' + (await page.innerText('section')).slice(0, 2000))
    } finally {
      await app.close()
    }
  }
}
