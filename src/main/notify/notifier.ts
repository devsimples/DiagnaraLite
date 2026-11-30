import { AI_PROVIDER_LABELS } from '@shared/ai-provider'
import { app, Notification, type BrowserWindow } from 'electron'
import type { RunSummary } from '@shared/runs'
import type { Investigator, VerdictMessage } from '../investigations/investigator'
import type { HumanRequestedMessage, RunEngine } from '../runs/engine'
import type { AppAlert, Bootstrap } from '../app/bootstrap'

/** macOS notifications. Clicking one brings the window up and, when it is about a run, opens that run. */
function notifier(getWindow: () => BrowserWindow | undefined, focusRun?: (runId: string) => void) {
  return (title: string, body: string, runId?: string) => {
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body })
    n.on('click', () => {
      const win = getWindow()
      if (win) {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      if (runId) focusRun?.(runId)
    })
    n.show()
  }
}

/** A confirmed bug is the main reason to look at the app. Other verdicts only update the board. */
export function wireVerdictNotifications(investigator: Investigator, getWindow: () => BrowserWindow | undefined, focusRun: (runId: string) => void): void {
  const show = notifier(getWindow, focusRun)
  investigator.on('verdict', (m: VerdictMessage) => {
    if (m.verdict.verdict !== 'bug') return
    const ticket = m.verdict.ticket.key ? ` · ${m.verdict.ticket.key}` : ''
    show(`Bug found (${m.verdict.severity})${ticket}`, m.verdict.title, m.runId)
  })
}

export function wireNotifications(engine: RunEngine, getWindow: () => BrowserWindow | undefined, focusRun: (runId: string) => void): void {
  const waiting = new Set<string>()
  const show = notifier(getWindow, focusRun)

  engine.on('human-requested', (m: HumanRequestedMessage) => {
    show(`${AI_PROVIDER_LABELS[m.provider]} needs your input`, m.question, m.runId)
  })

  engine.on('run-updated', (run: RunSummary) => {
    if (run.status === 'waiting_human') waiting.add(run.id)
    else waiting.delete(run.id)
    app.setBadgeCount(waiting.size)
    if (run.status === 'failed') show('Run failed', run.name, run.id)
    if (run.status === 'needs_attention') show('Run needs attention', run.name, run.id)
  })
}

/** Problems with the environment, such as an MCP server going down. The window shows a banner that says what to do. */
export function wireAlertNotifications(bootstrap: Bootstrap, getWindow: () => BrowserWindow | undefined): void {
  const show = notifier(getWindow)
  bootstrap.on('alert', (a: AppAlert) => show(a.title, a.body))
}
