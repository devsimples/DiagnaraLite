import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, SquareArrowOutUpRight } from 'lucide-react'
import type { CheckedFinding, ReviewStatus, ReviewSummary } from '@shared/reviews'
import { relativeTime } from '../components/format'
import { Markdown } from '../components/Markdown'

const STATUS_TONE: Record<ReviewStatus, string> = {
  prechecking: 'bg-accent-soft text-accent-700',
  reviewing: 'bg-accent-soft text-accent-700',
  done: 'bg-ok/12 text-[#0d7a4d]',
  skipped_no_changes: 'bg-surface-2 text-muted',
  failed: 'bg-crit/12 text-[#b3302e]'
}

const STATUS_LABEL: Record<ReviewStatus, string> = {
  prechecking: 'pre-check',
  reviewing: 'reviewing',
  done: 'done',
  skipped_no_changes: 'no changes',
  failed: 'failed'
}

const SEVERITY_TONE: Record<CheckedFinding['severity'], string> = {
  blocker: 'bg-crit/15 text-[#b3302e]',
  should_fix: 'bg-warn/15 text-[#9a6a06]',
  minor: 'bg-surface-2 text-muted'
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** Scheduled reviews of `kind: review` pipelines (ADR 0011): what each one checked, found and wrote. */
export function ReviewsPage({ ready, onOpenRun }: { ready: boolean; onOpenRun: (runId: string) => void }) {
  const [reviews, setReviews] = useState<ReviewSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const list = await window.lite.reviews.list()
    setReviews(list)
    setSelectedId((current) => current ?? list[0]?.id ?? null)
  }, [])

  useEffect(() => {
    if (!ready) return
    void load()
    return window.lite.reviews.onChanged(() => void load())
  }, [ready, load])

  const selected = reviews.find((r) => r.id === selectedId)

  return (
    <div className="flex h-full">
      <aside className="flex w-80 shrink-0 flex-col border-r border-line bg-surface">
        <div className="border-b border-line px-4 py-3">
          <h1 className="text-base font-semibold tracking-tight">Reviews</h1>
          <p className="text-xs text-muted">Scheduled reviews of review pipelines. Start one with Run now on the Pipelines page.</p>
        </div>
        <div className="flex-1 overflow-y-auto">
          {reviews.map((r) => (
            <button
              key={r.id}
              onClick={() => setSelectedId(r.id)}
              className={`block w-full border-b border-l-2 border-line/70 px-4 py-3 text-left hover:bg-surface-2 ${r.id === selectedId ? 'border-l-accent bg-accent-soft hover:bg-accent-soft' : 'border-l-transparent'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-ink">{r.pipelineName ?? 'deleted pipeline'}</span>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
              </div>
              <div className="mt-1 text-[11px] text-muted">
                {day(r.windowStart)} to {day(r.windowEnd)} · {r.trigger === 'manual' ? 'run now' : 'scheduled'} · {relativeTime(r.createdAt)}
              </div>
              {r.result && (
                <div className="mt-1 text-[11px] text-ink-soft">
                  {r.result.findings.length} findings, {r.result.findings.filter((f) => f.status === 'proven').length} proven
                </div>
              )}
            </button>
          ))}
          {reviews.length === 0 && <div className="p-4 text-sm text-muted">No reviews yet. Create a pipeline with kind: review and activate it.</div>}
        </div>
      </aside>
      <section className="min-w-0 flex-1 overflow-y-auto">
        {selected ? <ReviewDetail review={selected} onOpenRun={onOpenRun} /> : <div className="grid h-full place-items-center text-sm text-muted">Select a review.</div>}
      </section>
    </div>
  )
}

function ReviewDetail({ review: r, onOpenRun }: { review: ReviewSummary; onOpenRun: (runId: string) => void }) {
  const pc = r.precheck
  const res = r.result
  const changed = pc?.series.filter((s) => s.changed) ?? []
  return (
    <div className="mx-auto max-w-4xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{r.pipelineName ?? 'Review'}</h1>
          <p className="text-sm text-muted">
            {new Date(r.windowStart).toLocaleString()} to {new Date(r.windowEnd).toLocaleString()}
            {pc?.windowReason ? ` (${pc.windowReason})` : ''}
            {r.costUsd !== null ? ` · $${r.costUsd.toFixed(2)}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {r.runId && (
            <button onClick={() => onOpenRun(r.runId!)} className="flex items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1.5 text-xs font-medium hover:bg-surface">
              <SquareArrowOutUpRight className="size-3.5" /> Open session
            </button>
          )}
        </div>
      </header>

      {r.error && <div className="rounded-md border border-crit/40 bg-crit/8 px-3 py-2 text-sm text-[#b3302e]">{r.error}</div>}
      {r.folder && (
        <div className="flex items-center gap-2 text-xs text-muted">
          <FolderOpen className="size-3.5" /> Report and drafts in <span className="font-mono text-ink-soft">{r.folder}</span>
        </div>
      )}

      {res && (
        <Section title="Verdict">
          <p className="text-sm leading-relaxed text-ink">{res.verdict}</p>
          {Object.keys(res.builds).length > 0 && (
            <p className="mt-2 text-xs text-muted">
              Builds:{' '}
              {Object.entries(res.builds)
                .map(([env, build]) => `${env} ${build}`)
                .join(' · ')}
            </p>
          )}
        </Section>
      )}

      {pc && (
        <Section title="Pre-check">
          <p className="text-sm text-ink-soft">
            {pc.worthReviewing ? `Opened the review: ${pc.reasons.join('; ')}.` : 'Nothing moved beyond the thresholds, so no Claude session was opened.'}
            {pc.dashboardTitle ? ` Dashboard: ${pc.dashboardTitle}.` : ''}
          </p>
          {changed.length > 0 && (
            <table className="mt-2 w-full text-xs">
              <thead className="text-left text-muted">
                <tr className="[&_th]:border-b [&_th]:border-line [&_th]:py-1 [&_th]:font-medium">
                  <th>Series</th>
                  <th>Before</th>
                  <th>Now</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody className="[&_td]:border-b [&_td]:border-line [&_td]:py-1">
                {changed.map((s) => (
                  <tr key={`${s.query}|${s.scope}`}>
                    <td title={s.query}>
                      {s.source}
                      {s.env ? ` (${s.env})` : ''} <span className="font-mono text-muted">{s.scope}</span>
                    </td>
                    <td>{s.previous ?? '–'}</td>
                    <td>{s.current}</td>
                    <td>{s.relative === null ? 'new' : `${s.relative > 0 ? '+' : ''}${Math.round(s.relative * 100)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {pc.brokenQueries.length > 0 && <List title="Queries that failed" items={pc.brokenQueries.map((b) => `${b.where}: ${b.error}`)} />}
          {pc.rechecks.some((c) => c.action) && (
            <List title="Settled by the pre-check" items={pc.rechecks.filter((c) => c.action).map((c) => `${c.findingId}: ${c.action === 'quiet' ? 'went quiet after its fix' : 'came back'}`)} />
          )}
        </Section>
      )}

      {res && (
        <>
          {res.gates.length > 0 && <List title="Release gates" items={res.gates.map((g) => `${g.status === 'open' ? 'Open' : 'Closed'}: ${g.what}`)} />}
          <Section title={`Findings (${res.findings.length})`}>
            <div className="space-y-2">
              {res.findings.map((f) => (
                <FindingCard key={f.id} finding={f} />
              ))}
              {res.findings.length === 0 && <p className="text-sm text-muted">Nothing new or changed.</p>}
            </div>
          </Section>
          {res.ruledOut.length > 0 && <List title="Ruled out" items={res.ruledOut.map((x) => `${x.title}: ${x.reason}`)} />}
          {res.proposedNoise.length > 0 && (
            <List
              title="Proposed noise (add the ones you agree with to the known noise in CONTEXT.md)"
              items={res.proposedNoise.map((n) => `${n.attribute} = ${n.value}: ${n.reason}`)}
            />
          )}
          {res.skipped.length > 0 && <List title="Skipped areas" items={res.skipped.map((x) => `${x.area}: ${x.reason}`)} />}
          {res.brokenQueries.length > 0 && <List title="Queries the review found broken" items={res.brokenQueries.map((b) => `${b.where}: ${b.error}`)} />}
          <Section title="Report">
            <Markdown text={res.reportMarkdown} className="rounded-md border border-line bg-paper p-3 text-[13px] text-ink" />
          </Section>
        </>
      )}
    </div>
  )
}

function FindingCard({ finding: f }: { finding: CheckedFinding }) {
  const e = f.evidence
  return (
    <div className="rounded-md border border-line bg-card p-3 shadow-card">
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className={`rounded px-1.5 py-0.5 font-medium ${SEVERITY_TONE[f.severity]}`}>{f.severity.replace('_', ' ')}</span>
        <span className={`rounded px-1.5 py-0.5 font-medium ${f.status === 'proven' ? 'bg-accent-soft text-accent-700' : 'bg-warn/15 text-[#9a6a06]'}`}>{f.status}</span>
        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-muted">{f.change}</span>
        {f.envs.length > 0 && <span className="text-muted">{f.envs.join(', ')}</span>}
        <span className="ml-auto font-mono text-faint">{f.id}</span>
      </div>
      <div className="text-sm font-medium text-ink">{f.title}</div>
      {f.missing.length > 0 && <div className="mt-1 text-xs text-[#9a6a06]">Missing evidence: {f.missing.join(', ')}</div>}
      <dl className="mt-2 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-xs">
        {e.notExpected && <Row label="Not expected" value={e.notExpected} />}
        {e.mechanism && <Row label="Mechanism" value={`${e.mechanism.repo}/${e.mechanism.path}:${e.mechanism.line} at ${e.mechanism.sha}`} mono />}
        {e.divergence && <Row label="Divergence" value={e.divergence} />}
        {e.blastRadius && (
          <Row
            label="Blast radius"
            value={`${e.blastRadius.calls ?? '?'} calls, ${e.blastRadius.tenants ?? '?'} tenants, ${e.blastRadius.envs.join(', ') || 'no env'}${e.blastRadius.prodExposed ? ', production exposed' : ''}`}
          />
        )}
        {e.build && <Row label="Build" value={`samples ${e.build.sampleVersions.join(', ') || '?'}${e.build.fixVersion ? `, fix ${e.build.fixVersion}${e.build.fixDeployed ? ' deployed' : ''}` : ''}`} />}
        <Row label="Recheck" value={f.recheck.query} mono />
        {f.ticket.key && <Row label="Ticket" value={`${f.ticket.key} (${f.ticket.action})`} />}
      </dl>
      {e.samples.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-muted">Samples ({e.samples.length})</summary>
          {e.samples.map((s, i) => (
            <div key={i} className="mt-1 rounded border border-line bg-paper p-2 font-mono text-[11px]">
              <div className="text-muted">
                {s.ts} · {s.env}
                {s.traceId ? ` · trace ${s.traceId}` : ''}
              </div>
              <div className="whitespace-pre-wrap break-words text-ink">{s.message}</div>
            </div>
          ))}
        </details>
      )}
      {f.ticket.draftMarkdown && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-muted">Ticket draft</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words rounded border border-line bg-paper p-2 text-[11px]">{f.ticket.draftMarkdown}</pre>
        </details>
      )}
    </div>
  )
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className={`break-words text-ink ${mono ? 'font-mono text-[11px]' : ''}`}>{value}</dd>
    </>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-medium text-muted">{title}</h2>
      {children}
    </section>
  )
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <Section title={title}>
      <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-soft">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </Section>
  )
}
