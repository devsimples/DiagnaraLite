// Smoke test of the Company context page, against the built app with a throwaway CONTEXT.md and database.
// No Claude calls. Usage: npm run smoke:context
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checks, editorSelector, editorText, launchApp, sleep, throwawayDatabase } from './smoke-lib.mjs'

const file = join(mkdtempSync(join(tmpdir(), 'lite-smoke-context-')), 'CONTEXT.md')
const catalogFile = join(mkdtempSync(join(tmpdir(), 'lite-smoke-catalog-')), 'catalog.yaml')
const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({ LITE_DATABASE_URL: db.url, LITE_CONTEXT_FILE: file, LITE_CATALOG_FILE: catalogFile })
const { check, finish } = checks()
const editor = editorSelector('CONTEXT.md')

try {
  // First use: no file yet, the example is the starting point and Save creates the file.
  await page.click('button[aria-label="Company context"]')
  await page.waitForSelector('text=CONTEXT.md does not exist yet')
  check((await editorText(page, 'CONTEXT.md')).includes('## Applications'), 'without CONTEXT.md the editor starts from CONTEXT.example.md')
  await shot('70-context-first-use')
  await page.fill(editor, '# Context\n\n- orders-service is orders-api\n')
  await page.click('button:has-text("Create CONTEXT.md")')
  await page.waitForSelector('text=/Saved at/')
  check(readFileSync(file, 'utf8') === '# Context\n\n- orders-service is orders-api\n', 'saving creates CONTEXT.md with the edited text')

  // A draft survives switching pages.
  await page.fill(editor, '# Context\n\n- draft\n')
  await page.click('button[aria-label="Pipelines"]')
  await page.click('button[aria-label="Company context"]')
  check((await editorText(page, 'CONTEXT.md')) === '# Context\n\n- draft\n', 'an unsaved draft survives switching pages')

  // A Claude session edits the file meanwhile: the page warns instead of overwriting it.
  writeFileSync(file, '# Context\n\n- edited by a session\n')
  await page.keyboard.press('Meta+s')
  await page.waitForSelector('text=CONTEXT.md changed on disk')
  await shot('71-context-conflict')
  check(readFileSync(file, 'utf8') === '# Context\n\n- edited by a session\n', 'saving over a newer version on disk is refused')
  await page.click('button:has-text("Reload")')
  await sleep(200)
  check((await editorText(page, 'CONTEXT.md')) === '# Context\n\n- edited by a session\n', 'Reload shows the version on disk')

  // Without unsaved edits, the page picks up changes made outside when shown again.
  writeFileSync(file, '# Context\n\n- another edit\n')
  await page.click('button[aria-label="Runs"]')
  await page.click('button[aria-label="Company context"]')
  await page.waitForFunction(
    () => document.querySelector('[aria-label="CONTEXT.md"]')?.closest('.cm-editor')?.parentElement?.liteView?.state.doc.toString() === '# Context\n\n- another edit\n'
  )
  check(true, 'the page reloads CONTEXT.md when shown again')
  check(readdirSync(dirname(file)).join() === 'CONTEXT.md', 'no temporary file is left next to CONTEXT.md')
  await shot('72-context-saved')

  // catalog.yaml in its own tab: starts from the example, is validated while typing and never saved invalid.
  const catalogEditor = editorSelector('catalog.yaml')
  await page.click('[role="tab"]:has-text("catalog.yaml")')
  await page.waitForSelector('text=catalog.yaml does not exist yet')
  check((await editorText(page, 'catalog.yaml')).includes('apps:'), 'without catalog.yaml the editor starts from catalog.example.yaml')
  await page.fill(catalogEditor, 'apps:\n  orders-service:\n    datadog_service: orders-api\n')
  await page.waitForSelector('ul[aria-label="Problems"] >> text=apps.orders-service.repo')
  check(await page.isDisabled('button:has-text("Create catalog.yaml")'), 'an invalid catalog cannot be saved')
  await shot('73-catalog-invalid')
  const valid = 'apps:\n  orders-service:\n    repo: ~/dev/orders-service\n    datadog_service: orders-api\n'
  await page.fill(catalogEditor, valid)
  await page.waitForSelector('ul[aria-label="Problems"]', { state: 'detached' })
  await page.keyboard.press('Meta+s')
  await page.waitForFunction(() => [...document.querySelectorAll('div')].some((d) => d.textContent?.startsWith('Saved at') && d.offsetParent !== null))
  check(readFileSync(catalogFile, 'utf8') === valid, 'saving creates catalog.yaml with the edited text')
  check(readFileSync(file, 'utf8') === '# Context\n\n- another edit\n', 'saving the catalog does not touch CONTEXT.md')

  // The tabs keep separate drafts.
  await page.fill(catalogEditor, `${valid}# rascunho\n`)
  await page.click('[role="tab"]:has-text("CONTEXT.md")')
  await page.click('[role="tab"]:has-text("catalog.yaml")')
  check((await editorText(page, 'catalog.yaml')) === `${valid}# rascunho\n`, 'an unsaved catalog draft survives switching tabs')

  // Settings reflects the saved catalog without a restart.
  await page.click('button[aria-label="Settings"]')
  await page.waitForSelector('text=1 apps, 0 databases')
  check(true, 'Settings shows the saved catalog')
  await page.click('button[aria-label="Company context"]')
  await shot('74-catalog-saved')
} finally {
  await app.close()
  await db.drop()
}
finish()
