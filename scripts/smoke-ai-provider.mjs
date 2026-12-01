// Smoke test of Settings > AI provider (story 003, slice A) against the built app, with a throwaway database and
// preferences file. Claude Code starts pointed at a program that does not exist, so the app must come up without an AI
// provider. GitHub Copilot is a fake script that only answers --version. No model is called.
// Usage: npm run smoke:ai-provider
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checks, launchApp, throwawayDatabase, waitFor } from './smoke-lib.mjs'

const dir = mkdtempSync(join(tmpdir(), 'lite-smoke-ai-'))
const fakeCopilot = join(dir, 'copilot')
writeFileSync(fakeCopilot, '#!/bin/sh\necho "GitHub Copilot CLI 1.0.90"\n')
chmodSync(fakeCopilot, 0o755)
const prefsFile = join(dir, 'preferences.json')
writeFileSync(
  prefsFile,
  JSON.stringify({ errorSound: { enabled: false, sound: 'Glass' }, ai: { provider: 'claude-code', commands: { 'claude-code': '/nowhere/claude', copilot: fakeCopilot } } })
)
const prefs = () => JSON.parse(readFileSync(prefsFile, 'utf8'))

const db = await throwawayDatabase()
const { app, page, shot } = await launchApp({ LITE_DATABASE_URL: db.url, LITE_PREFERENCES_FILE: prefsFile, LITE_EXPERIMENTAL_COPILOT: '1' })
const { check, finish } = checks()
const status = () => page.evaluate(() => window.lite.system.status())
const card = (name) => page.getByRole('region', { name })

try {
  let s = await status()
  check(s.ready, 'the environment comes up without an AI provider: database, Lite MCP and pipelines do not need one')
  check(s.ai.state === 'error' && s.ai.detail.includes('/nowhere/claude does not exist'), `the AI provider check says why: ${s.ai.detail}`)

  await page.click('button[aria-label="Settings"]')
  const aiTab = page.locator('[role="tab"]:has-text("AI provider")')
  check((await aiTab.locator('[title="Needs attention"]').count()) === 1, 'the AI provider tab is flagged while the provider in use is not ready')
  await aiTab.click()
  await card('Claude Code').waitFor()
  check((await card('Claude Code').innerText()).includes('Not installed'), 'the Claude Code card says it is not installed')
  check((await card('Claude Code').innerText()).includes('curl -fsSL https://claude.ai/install.sh | bash'), 'and shows how to install it')
  check((await card('GitHub Copilot').innerText()).includes('Not supported yet'), 'the GitHub Copilot card says Lite cannot run it yet')
  check((await card('GitHub Copilot').innerText()).includes('copilot login'), 'and shows how to sign in')
  await shot('90-ai-provider-not-ready')

  // A command with arguments is refused and nothing is saved.
  const claudeCommand = page.locator('#command-claude-code')
  await claudeCommand.fill('claude --yolo')
  await claudeCommand.press('Enter')
  await card('Claude Code').locator('text=use a program name or an absolute path').waitFor({ timeout: 10_000 })
  check(prefs().ai.commands['claude-code'] === '/nowhere/claude', 'a command with arguments is refused and not saved')
  check(!(await card('Claude Code').innerText()).includes('ZodError'), 'the refusal reads as a sentence, not a validation dump')

  // Clearing the command goes back to `claude` on PATH, which this machine has.
  await claudeCommand.fill('')
  await claudeCommand.press('Enter')
  s = await waitFor(async () => {
    const now = await status()
    return now.ai.state === 'ok' ? now : undefined
  }, 30_000, 500)
  check(s?.ai.state === 'ok', `clearing the command finds Claude Code on PATH: ${s?.ai.detail}`)
  check(prefs().ai.commands['claude-code'] === undefined, 'the override is removed from the preferences file')
  await shot('91-ai-provider-ready')

  // A finished Claude Code run, written straight to the database so no model is called.
  const runId = randomUUID()
  await db.query(
    `insert into runs (id, name, kind, status, cwd, provider, started_at, ended_at) values ($1, 'smoke · claude run', 'general_chat', 'completed', '/tmp', 'claude-code', now(), now())`,
    [runId]
  )

  await page.getByRole('radio', { name: /GitHub Copilot/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Switch to GitHub Copilot' })
  await dialog.waitFor()
  const dialogText = await dialog.innerText()
  check(dialogText.includes('Lite will use GitHub Copilot for every chat and investigation'), 'the switch dialog says what changes')
  check(dialogText.includes('GitHub Copilot is not ready'), 'and warns that nothing starts until Copilot is ready')
  await shot('92-ai-provider-switch-dialog')
  await dialog.getByRole('button', { name: 'Switch' }).click()
  s = await waitFor(async () => {
    const now = await status()
    return now.ai.provider === 'copilot' ? now : undefined
  }, 10_000, 300)
  check(s?.ai.provider === 'copilot' && s.ai.state === 'error', 'GitHub Copilot is now the provider in use, not ready')
  check(prefs().ai.provider === 'copilot', 'the choice is saved in the preferences file')

  await page.click('button[aria-label="Runs"]')
  const row = page.locator(`[data-run-id="${runId}"]`)
  await row.waitFor()
  check((await row.innerText()).includes('Read-only'), 'the Claude Code run is marked read-only in the list')
  await row.click()
  await page.locator('text=Started with Claude Code. Switch to Claude Code in Settings, AI provider, to continue it.').waitFor()
  await page.locator('textarea').last().fill('continue')
  check(await page.getByRole('button', { name: 'Send' }).isDisabled(), 'the chat of a read-only run cannot send')
  await shot('93-ai-provider-read-only-run')
  const refused = await page.evaluate((id) => window.lite.runs.send(id, 'x').then(() => 'sent', (e) => String(e)), runId)
  check(refused.includes('Started with Claude Code'), 'the engine refuses it too, not only the screen')

  await page.click('button[aria-label="New chat"]')
  await page.locator('text=GitHub Copilot is not ready').first().waitFor()
  check(await page.getByRole('button', { name: 'Send' }).isDisabled(), 'a new chat cannot start while GitHub Copilot is not ready')
  await shot('94-ai-provider-new-chat-blocked')

  // Back to Claude Code: the run can be continued again.
  await page.click('button[aria-label="Settings"]')
  await page.locator('[role="tab"]:has-text("AI provider")').click()
  await page.getByRole('radio', { name: /Claude Code/ }).click()
  await page.getByRole('dialog', { name: 'Switch to Claude Code' }).getByRole('button', { name: 'Switch' }).click()
  s = await waitFor(async () => {
    const now = await status()
    return now.ai.provider === 'claude-code' && now.ai.state === 'ok' ? now : undefined
  }, 10_000, 300)
  check(!!s, 'switching back to Claude Code makes it ready again')
  await page.click('button[aria-label="Runs"]')
  check(!(await page.locator(`[data-run-id="${runId}"]`).innerText()).includes('Read-only'), 'the Claude Code run is no longer read-only')
} finally {
  await app.close()
  await db.drop()
}
finish()
