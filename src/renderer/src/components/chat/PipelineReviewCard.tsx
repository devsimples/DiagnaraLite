import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, CircleAlert, FlaskConical, Loader2, Play, Workflow } from 'lucide-react'
import type { DryRunResult, PipelineReview, PipelineStatus } from '@shared/pipelines'
import { relativeTime } from '../format'

const STATUS_TONE: Record<PipelineStatus, string> = {
  draft: 'bg-surface-2 text-muted',
  active: 'bg-ok/12 text-[#0d7a4d]',
  paused: 'bg-warn/15 text-[#9a6a06]',
  error: 'bg-crit/12 text-[#b3302e]'
}
const BUTTON = 'inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-3 py-1.5 text-sm font-medium text-ink-soft shadow-card hover:bg-surface disabled:opacity-40'
const PRIMARY = 'inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white shadow-card hover:bg-accent-600 disabled:opacity-40'

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
const minutes = (r: DryRunResult) => Math.round((Date.parse(r.to) - Date.parse(r.from)) / 60_000)

/**
 * Review card under pipeline_create and pipeline_update in the chat (story 004). Follows the pipeline's current state,
 * not the one at the time of the conversation. Activating is always the engineer's click.
 */
export function PipelineReviewCard({ pipelineId }: { pipelineId: string }) {
  const [review, setReview] = useState<PipelineReview | null>(null)
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState<'test' | 'activate' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showYaml, setShowYaml] = useState(false)

  const load = useCallback(async () => {
    try {
      setReview(await window.lite.pipelines.review(pipelineId))
      setMissing(false)
    } catch {
      setMissing(true)
    }
  }, [pipelineId])
  useEffect(() => {
    void load()
    return window.lite.pipelines.onChanged(() => void load())
  }, [load])

  const act = async (kind: 'test' | 'activate', action: () => Promise<unknown>) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
      await load()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  if (missing) return <div className="rounded-md border border-line bg-card px-4 py-3 text-sm text-muted">This pipeline was deleted.</div>
  if (!review) return null
  const p = review.pipeline
  const dry = review.dryRun
  const canActivate = review.problems.length === 0 && p.status !== 'active'

  return (
    <section aria-label={`Pipeline ${p.name}`} className="rounded-lg border border-accent-line bg-card shadow-card">
      <header className="flex items-start gap-3 border-b border-line px-4 py-3">
        <Workflow className="mt-0.5 size-4 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium text-ink">{p.name}</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[p.status]}`}>{p.status}</span>
          </div>
          {p.description && <div className="text-sm text-muted">{p.description}</div>}
        </div>
      </header>

      <div className="space-y-3 px-4 py-3 text-sm">
        <ul aria-label="What this pipeline does" className="list-disc space-y-1 pl-5 text-ink">
          {review.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>

        {review.problems.length > 0 && (
          <div role="alert" className="rounded-md border border-crit/40 bg-crit/8 px-3 py-2 text-[#b3302e]">
            <div className="mb-1 flex items-center gap-1.5 font-medium">
              <CircleAlert className="size-4" /> Fix before activating
            </div>
            <ul className="list-disc space-y-0.5 pl-5">
              {review.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        )}

        <div aria-label="Last test" className="rounded-md bg-surface px-3 py-2">
          {dry ? (
            <>
              <div className="text-ink">
                Last {minutes(dry)} min: <b>{dry.eventsFetched}</b> error logs, <b>{dry.newSignatures}</b> new errors, {dry.knownSignatures} already known
                {dry.truncated ? ' (more logs than one test reads)' : ''}.
                <span className="text-muted"> Tested {relativeTime(dry.ranAt)}, without Claude.</span>
              </div>
              {dry.samples.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 font-mono text-[11px] text-ink-soft">
                  {dry.samples.map((s, i) => (
                    <li key={i} className="truncate">
                      {s.known ? <span className="text-muted">[{s.known}]</span> : <span className="text-accent-700">[new]</span>} {s.occurrences}× {s.service ?? '?'}
                      {s.errorKind ? ` ${s.errorKind}` : ''} · {s.normalizedMessage}
                      {s.stackFrames === 0 ? <span className="text-[#9a6a06]"> · no stack</span> : ''}
                    </li>
                  ))}
                </ul>
              )}
              {dry.warnings.length > 0 && <div className="mt-1 text-xs text-[#9a6a06]">{dry.warnings.join('; ')}</div>}
            </>
          ) : (
            <div className="text-muted">Not tested yet. The test reads the window once from the log source, without Claude and without saving anything.</div>
          )}
        </div>

        <button onClick={() => setShowYaml(!showYaml)} className="flex items-center gap-1 text-xs text-muted hover:text-ink">
          <ChevronRight className={`size-3.5 transition ${showYaml ? 'rotate-90' : ''}`} /> YAML
        </button>
        {showYaml && <pre className="max-h-72 overflow-auto rounded-md bg-surface px-3 py-2 font-mono text-[11px] text-ink-soft">{p.yaml}</pre>}

        {error && <div className="text-sm text-crit">{error}</div>}
      </div>

      <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
        {/* A review's dry run is its pre-check, which the chat runs with pipeline_dry_run. */}
        {p.kind !== 'review' && (
          <button className={BUTTON} disabled={busy !== null} onClick={() => void act('test', () => window.lite.pipelines.dryRun(p.id))}>
            {busy === 'test' ? <Loader2 className="size-3.5 animate-spin" /> : <FlaskConical className="size-3.5" />} Test without Claude
          </button>
        )}
        <button
          className={PRIMARY}
          disabled={busy !== null || !canActivate}
          title={p.status === 'active' ? 'Already active' : review.problems.length ? 'Fix the problems first' : 'Start polling on schedule'}
          onClick={() => void act('activate', () => window.lite.pipelines.activate(p.id))}
        >
          {busy === 'activate' ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />} {p.status === 'active' ? 'Active' : 'Activate'}
        </button>
      </footer>
    </section>
  )
}
