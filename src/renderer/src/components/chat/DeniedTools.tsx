import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import type { RunSummary } from '@shared/runs'

const preview = (input: unknown) => {
  const text = JSON.stringify(input)
  return text && text.length > 160 ? `${text.slice(0, 160)}…` : text
}

/** Tools denied because nobody could approve them during the run, with "Allow and resume" (spec D6). */
export function DeniedTools({ run, readOnly }: { run: RunSummary; readOnly: boolean }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (run.permissionDenials.length === 0 || run.status === 'running' || run.status === 'queued') return null

  const allow = async (tool: string) => {
    setBusy(tool)
    setError(null)
    try {
      await window.lite.runs.allowAndResume(run.id, tool)
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="rounded-lg border border-warn/40 bg-warn/8 p-4">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-[#9a6a06]">
        <ShieldAlert className="size-4" /> Denied during this run
      </div>
      <p className="mb-3 text-xs text-muted">
        Nobody could approve these tools while the run was unattended. Allowing one adds it to {run.pipelineId ? "the pipeline's access.tools" : 'this run'} and resumes the session.
      </p>
      <ul className="space-y-2">
        {run.permissionDenials.map((d) => (
          <li key={d.toolName} className="flex items-start justify-between gap-3 rounded-md border border-line bg-card px-3 py-2">
            <div className="min-w-0">
              <div className="font-mono text-xs text-ink">{d.toolName}</div>
              {d.input !== null && <div className="truncate font-mono text-[11px] text-muted">{preview(d.input)}</div>}
            </div>
            <button
              onClick={() => void allow(d.toolName)}
              disabled={busy !== null || readOnly}
              {...(readOnly ? { title: 'Read-only: started with another AI provider' } : {})}
              className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white shadow-card hover:bg-accent-600 disabled:opacity-40"
            >
              {busy === d.toolName ? 'Resuming…' : 'Allow and resume'}
            </button>
          </li>
        ))}
      </ul>
      {error && <div className="mt-2 text-xs text-crit">{error}</div>}
    </div>
  )
}
