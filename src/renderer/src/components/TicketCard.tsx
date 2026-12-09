import { useEffect, useState } from 'react'
import { Ticket } from 'lucide-react'
import type { SandboxIssue } from '@shared/tickets'
import { dateTime, relativeTime } from './format'

/** The linked ticket from the local sandbox Jira (ADR 0008). */
export function TicketCard({ ticketKey }: { ticketKey: string }) {
  const [issue, setIssue] = useState<SandboxIssue | null | undefined>(undefined)
  useEffect(() => {
    void window.lite.tickets.get(ticketKey).then(setIssue)
  }, [ticketKey])

  if (issue === undefined) return null
  if (issue === null)
    return (
      <div className="rounded-lg border border-line bg-card p-3 text-sm text-muted">
        Ticket <span className="font-mono">{ticketKey}</span> is not in the sandbox Jira.
      </div>
    )

  return (
    <div className="rounded-lg border border-line bg-card p-4 shadow-card">
      <div className="mb-1 flex items-center gap-2 text-xs text-muted">
        <Ticket className="size-3.5" />
        <span className="font-mono font-medium text-ink-soft">{issue.key}</span>
        <span>{issue.type}</span>
        <span className="rounded bg-surface-2 px-1.5 py-0.5">{issue.status}</span>
        <span className="ml-auto" title={relativeTime(issue.createdAt)}>sandbox · created {dateTime(issue.createdAt)}</span>
      </div>
      <div className="font-semibold text-ink">{issue.summary}</div>
      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-sm text-ink-soft">{issue.description}</pre>
      {issue.comments.length > 0 && (
        <div className="mt-3 space-y-2 border-t border-line pt-3">
          <div className="text-xs font-medium text-muted">Comments ({issue.comments.length})</div>
          {issue.comments.map((c, i) => (
            <div key={i} className="rounded-md bg-paper px-3 py-2 text-sm text-ink-soft">
              <div className="mb-1 text-[11px] text-muted" title={relativeTime(c.createdAt)}>{dateTime(c.createdAt)}</div>
              <pre className="whitespace-pre-wrap break-words font-sans">{c.body}</pre>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
