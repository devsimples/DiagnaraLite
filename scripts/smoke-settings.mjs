// Smoke test of the Settings page and its tabs: system checks, MCP servers available to Lite, access profiles and alerts,
// against the built app with a throwaway database and catalog. Runs the real `claude mcp list`, which calls no model.
// Usage: npm run smoke:settings
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checks, launchApp, sleep, throwawayDatabase, waitFor } from './smoke-lib.mjs'

const catalogFile = join(mkdtempSync(join(tmpdir(), 'lite-smoke-settings-')), 'catalog.yaml')
writeFileSync(
  catalogFile,
  `# smoke catalog
mcp_servers:
  datadog:
    names: [datadog, "claude.ai Datadog"]
    tools: [search_datadog_logs]
  github:
    names: [lite-smoke-missing-server]
profiles:
  git-history:
    description: Read the git history
    default: true
    tools: ["Bash(git log:*)"]
`
)
const catalog = () => readFileSync(catalogFile, 'utf8')
const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({ LITE_DATABASE_URL: db.url, LITE_CATALOG_FILE: catalogFile })
const { check, finish } = checks()

try {
  await page.click('button[aria-label="Settings"]')
  const systemChecks = page.getByRole('list', { name: 'System checks' })
  await systemChecks.waitFor()
  const checkLabels = await systemChecks.getByRole('listitem').allInnerTexts()
  check(checkLabels.length === 5, `System lists the AI provider, Docker, Database, Local MCP server and Catalog (${checkLabels.length} checks)`)
  check((await systemChecks.locator('text=Datadog').count()) === 0, 'the Datadog connection is not repeated in System: the MCP servers tab shows it')
  const columns = await systemChecks.getByRole('listitem').evaluateAll((rows) => new Set(rows.map((r) => Math.round(r.getBoundingClientRect().left))).size)
  check(columns === 2, `the system checks are laid out in two columns (${columns})`)
  const tabs = await page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab').allInnerTexts()
  check(tabs.map((t) => t.trim()).join('|') === 'System|AI provider|Log sources|MCP servers|Access profiles|Alerts', `Settings is split into tabs: ${tabs.join(', ')}`)
  await shot('79-settings-system')

  await page.click('[role="tab"]:has-text("MCP servers")')
  await page.getByRole('heading', { name: 'Available to Lite', exact: true }).waitFor()
  check((await page.getByRole('list', { name: 'System checks' }).count()) === 0, 'switching tabs hides the system checks')
  const status = await waitFor(async () => {
    const s = await page.evaluate(() => window.lite.system.status())
    return s.mcpServers.state !== 'pending' ? s : undefined
  }, 180_000)
  check(status?.mcpServers.state === 'ok', `claude mcp list finished: ${status?.mcpServers.detail}`)
  check((await page.locator('text=search_datadog_logs').count()) === 1, 'an available server shows the tools it is limited to')
  check((await page.locator('text=not in Claude Code').count()) === 1, 'an available name Claude Code does not have is flagged')
  await shot('80-settings-mcp')

  // Add sandbox-jira from the Claude Code list, limit its tools, then remove it: each step is written to catalog.yaml.
  const row = page.locator('li[data-server="sandbox-jira"]')
  await row.getByRole('button', { name: 'Add to Lite' }).click()
  await row.getByRole('combobox').waitFor()
  const overflow = await page.evaluate(() => {
    const main = document.querySelector('main')
    const scroller = main?.querySelector('.overflow-auto, .overflow-y-auto') ?? main
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, main: scroller ? scroller.scrollWidth - scroller.clientWidth : 0 }
  })
  check(overflow.page <= 0 && overflow.main <= 0, `opening the add form keeps the page within its width (${JSON.stringify(overflow)})`)
  const card = await page.locator('ul.divide-y').boundingBox()
  const form = await row.boundingBox()
  check(Boolean(card && form && form.x + form.width <= card.x + card.width + 1), 'the add form stays inside its card')
  await row.scrollIntoViewIfNeeded()
  await shot('80a-settings-mcp-add-form')
  await row.getByRole('button', { name: 'Add', exact: true }).click()
  const added = await waitFor(async () => catalog().includes('sandbox-jira'), 10_000, 300)
  check(added && catalog().includes('# smoke catalog'), 'Add to Lite writes the server to catalog.yaml and keeps its comments')
  const jiraCard = page.locator('div.rounded-lg', { has: page.locator('span.font-mono', { hasText: /^sandbox-jira$/ }) })
  await jiraCard.waitFor()
  check((await jiraCard.locator('text=all tools').count()) === 1, 'a new server allows every tool')
  // Choose tools asks a Claude session for the tool list (control requests only, no model call) and shows checkboxes.
  await jiraCard.getByRole('button', { name: 'Choose tools' }).click()
  const dialog = page.getByRole('dialog', { name: 'Tools of sandbox-jira' })
  await dialog.getByRole('checkbox').first().waitFor({ timeout: 90_000 })
  const jiraTools = await dialog.getByRole('checkbox').evaluateAll((boxes) => boxes.map((b) => b.getAttribute('aria-label')))
  check(['add_comment', 'create_issue', 'get_issue', 'search_issues'].every((t) => jiraTools.includes(t)), `the dialog lists the sandbox-jira tools: ${jiraTools.join(', ')}`)
  await dialog.getByRole('radio', { name: 'Only the selected tools' }).check()
  await dialog.getByRole('checkbox', { name: 'search_issues', exact: true }).check()
  await dialog.getByRole('checkbox', { name: 'get_issue', exact: true }).check()
  await shot('80b-settings-mcp-tools-dialog')
  await dialog.getByRole('button', { name: 'Save' }).click()
  const limited = await waitFor(async () => catalog().includes('get_issue') && catalog().includes('search_issues') && !catalog().includes('create_issue'), 10_000, 300)
  check(limited, 'Choose tools writes the checked tools to catalog.yaml')
  const closed = await dialog
    .waitFor({ state: 'detached', timeout: 5_000 })
    .then(() => true)
    .catch(() => false)
  check(closed, 'saving closes the dialog')
  await shot('80c-settings-mcp-added')

  // The datadog card lists the tools of its connected names, with the one in catalog.yaml already checked.
  const datadogCard = page.locator('div.rounded-lg', { has: page.locator('span.font-mono', { hasText: /^datadog$/ }) })
  await datadogCard.getByRole('button', { name: 'Choose tools' }).click()
  const ddDialog = page.getByRole('dialog', { name: 'Tools of datadog' })
  await ddDialog.getByRole('checkbox').first().waitFor({ timeout: 90_000 })
  const ddCount = await ddDialog.getByRole('checkbox').count()
  check(ddCount > 1, `the datadog dialog lists ${ddCount} tools`)
  check(await ddDialog.getByRole('checkbox', { name: 'search_datadog_logs', exact: true }).isChecked(), 'the tool already in catalog.yaml is checked')
  await ddDialog.getByRole('button', { name: 'Cancel' }).click()
  await jiraCard.getByRole('button', { name: 'Remove' }).click()
  const removed = await waitFor(async () => !catalog().includes('sandbox-jira'), 10_000, 300)
  check(removed, 'Remove takes the server out of catalog.yaml')
  await sleep(300)

  // An available server with no connected name raises an alert; datadog stays quiet while one name is connected.
  const alerts = status?.mcpAlerts.map((a) => a.server) ?? []
  check(alerts.includes('github'), `the missing github server raises an alert: ${alerts.join(', ')}`)
  const datadogUp = status?.mcpServers.servers.some((s) => (s.name === 'datadog' || s.name === 'claude.ai Datadog') && s.status === 'connected')
  check(alerts.includes('datadog') === !datadogUp, 'datadog alerts only when none of its names is connected')
  check(!alerts.includes('idea'), 'servers that are not available to Lite never alert')
  await page.click('button[aria-label="Error board"]')
  const banner = page.getByRole('alert')
  await banner.waitFor()
  check((await banner.textContent())?.includes('MCP server github is unavailable'), 'a banner on every page says which server is unavailable')
  await shot('81-mcp-alert-banner')
  await banner.getByRole('button', { name: 'Open Settings' }).click()
  await page.getByRole('heading', { name: 'Available to Lite', exact: true }).waitFor()
  check(true, 'the banner opens the MCP servers tab')

  await page.click('[role="tab"]:has-text("Access profiles")')
  await page.waitForSelector('text=Read the git history')
  check(true, 'profiles from catalog.yaml are shown')

  await page.click('[role="tab"]:has-text("Alerts")')
  await page.waitForSelector('text=Play a sound on new errors')
  check(true, 'the alerts tab shows the error sound switch')
} finally {
  await app.close()
  await db.drop()
}
finish()
