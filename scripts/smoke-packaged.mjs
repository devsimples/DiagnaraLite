// Smoke test of the installable build: opens the app from dist/ the way a user would, with a throwaway workspace,
// database, preferences and secrets. No Claude calls. Usage: npm run dist && npm run smoke:packaged
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP_DIR, checks, launchApp, throwawayDatabase } from './smoke-lib.mjs'

/** The unpacked app electron-builder leaves next to the installers, per system. */
function packagedExecutable() {
  const dist = join(APP_DIR, 'dist')
  const candidates = {
    darwin: [`mac-${process.arch}`, 'mac', 'mac-universal'].map((d) => join(dist, d, 'Diagnara Lite.app/Contents/MacOS/Diagnara Lite')),
    win32: [join(dist, 'win-unpacked', 'Diagnara Lite.exe')],
    linux: [join(dist, 'linux-unpacked', 'diagnara-lite')]
  }[process.platform] ?? []
  const found = candidates.find((f) => existsSync(f))
  if (!found) throw new Error(`no packaged app in dist/ for ${process.platform}; run npm run dist first`)
  return found
}

const scratch = mkdtempSync(join(tmpdir(), 'lite-smoke-packaged-'))
const workspace = join(scratch, 'workspace')
const db = await throwawayDatabase()
const { app, page, shot } = await launchApp(
  {
    LITE_DATABASE_URL: db.url,
    LITE_WORKSPACE_DIR: workspace,
    LITE_PREFERENCES_FILE: join(scratch, 'preferences.json'),
    LITE_SECRETS_FILE: join(scratch, 'secrets.json')
  },
  { executablePath: packagedExecutable(), args: [] }
)
const { check, finish } = checks()

try {
  check(await app.evaluate(({ app }) => app.isPackaged), 'runs as an installed app')
  const status = await page.evaluate(() => window.lite.system.status())
  check(status.database.state === 'ok', `migrations from the bundled resources ran (${status.database.detail})`)
  check(status.appRoot === workspace, `the workspace is the writable folder (${status.appRoot})`)
  const claudeMd = join(workspace, 'CLAUDE.md')
  check(existsSync(claudeMd) && readFileSync(claudeMd, 'utf8') === readFileSync(join(APP_DIR, 'CLAUDE.md'), 'utf8'), 'CLAUDE.md was copied to the workspace')
  check(['catalog.example.yaml', 'CONTEXT.example.md'].every((f) => existsSync(join(workspace, f))), 'the examples CLAUDE.md refers to are in the workspace')

  const context = await page.evaluate(() => window.lite.context.get('context'))
  check(!context.exists && context.content.includes('## Applications'), 'without CONTEXT.md the editor starts from the bundled example')
  await page.evaluate(() => window.lite.context.save('context', '# Acme\n', null))
  check(readFileSync(join(workspace, 'CONTEXT.md'), 'utf8') === '# Acme\n', 'saving CONTEXT.md writes to the workspace, not into the app bundle')

  await page.click('button[aria-label="Settings"]')
  await page.waitForSelector(`text=workspace folder: ${workspace}`)
  check(true, 'Settings shows the workspace folder')
  await shot('90-packaged-settings')
} finally {
  await app.close()
  await db.drop()
}
finish()
