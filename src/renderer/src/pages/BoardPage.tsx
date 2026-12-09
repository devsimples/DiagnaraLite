import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, FunnelX, MessagesSquare, Microscope, RotateCcw, SquareArrowOutUpRight, X } from 'lucide-react'
import { BOARD_COLUMNS, type LogEvent, type SignatureStatus, type SignatureSummary } from '@shared/signals'
import { ALL, applyBoardView, boardFilterOptions, type BoardFilter, type BoardSort, type BoardView } from '../components/board-view'
import { Sparkline } from '../components/Sparkline'
import { useBoardView } from '../store/board'
import { compactNumber, dateTime, relativeTime } from '../components/format'
import { useRuns } from '../store/runs'
import { TicketCard } from '../components/TicketCard'
import { SeverityBadge, VerdictCard, VerdictLabel } from '../components/VerdictCard'

const CLOSED: SignatureStatus[] = ['resolved', 'quiet', 'ignored', 'not_a_bug', 'duplicate']

export function BoardPage({ ready, onOpenRun }: { ready: boolean; onOpenRun: (runId: string) => void }) {
  const [signatures, setSignatures] = useState<SignatureSummary[]>([])
  const [pipelines, setPipelines] = useState<{ id: string; name: string }[]>([])
  const [selected, setSelected] = useState<SignatureSummary | null>(null)
  const [, setClock] = useState(0)
  const view = useBoardView((s) => s.view)

  // Errors known before the deploy (baseline) only feed the dedup; the board never shows them.
  const load = useCallback(async () => setSignatures((await window.lite.signatures.list()).filter((s) => s.status !== 'baseline')), [])
  const loadPipelines = useCallback(async () => setPipelines(await window.lite.pipelines.list()), [])

  useEffect(() => {
    if (!ready) return
    void load()
    void loadPipelines()
    const off = window.lite.signatures.onChanged(() => void load())
    const offPipelines = window.lite.pipelines.onChanged(() => void loadPipelines())
    const timer = setInterval(() => setClock((c) => c + 1), 30_000)
    return () => {
      off()
      offPipelines()
      clearInterval(timer)
    }
  }, [ready, load, loadPipelines])

  const visible = useMemo(() => applyBoardView(signatures, view), [signatures, view])
  const options = useMemo(() => boardFilterOptions(signatures, pipelines), [signatures, pipelines])
  const grouped = useMemo(() => BOARD_COLUMNS.map((c) => ({ ...c, items: visible.filter((s) => c.statuses.includes(s.status)) })), [visible])
  const open = signatures.filter((s) => !CLOSED.includes(s.status)).length

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-line bg-card px-6 py-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Error board</h1>
          <p className="text-sm text-muted">
            {open} open {open === 1 ? 'signature' : 'signatures'} · {signatures.length} total
          </p>
        </div>
      </header>
      <BoardToolbar options={options} shown={visible.length} total={signatures.length} />
      <div className="flex min-h-0 flex-1 gap-4 overflow-x-auto p-4">
        {grouped.map((col) => (
          <section key={col.title} className="flex min-w-60 flex-1 flex-col rounded-lg bg-surface">
            <div className="flex items-center justify-between px-3 py-2 text-sm font-medium text-ink-soft">
              {col.title}
              <span className="rounded-full bg-surface-2 px-2 text-xs text-muted">{col.items.length}</span>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-2">
              {col.items.map((s) => (
                <SignatureCard key={s.id} signature={s} onOpen={() => setSelected(s)} />
              ))}
              {col.items.length === 0 && <div className="px-2 py-6 text-center text-xs text-faint">Nothing here</div>}
            </div>
          </section>
        ))}
      </div>
      {selected && (
        <SignatureDrawer
          signature={signatures.find((s) => s.id === selected.id) ?? selected}
          onClose={() => setSelected(null)}
          onOpenRun={onOpenRun}
        />
      )}
    </div>
  )
}

const SORTS: { value: BoardSort; label: string }[] = [
  { value: 'lastSeen', label: 'Last seen' },
  { value: 'firstSeen', label: 'First seen' },
  { value: 'occurrences', label: 'Occurrences' }
]

/** `<select>` values are strings, so "no value" (null) gets a sentinel that no service, env or id can take. */
const NONE = '\u0000'
const toOption = (filter: BoardFilter) => (filter === null ? NONE : filter)
const fromOption = (value: string): BoardFilter => (value === NONE ? null : value)

function BoardToolbar({ options, shown, total }: { options: ReturnType<typeof boardFilterOptions>; shown: number; total: number }) {
  const { view, update, reset } = useBoardView()
  const filtered = view.service !== ALL || view.env !== ALL || view.pipelineId !== ALL
  const ascending = view.direction === 'asc'

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-card px-6 py-2.5 text-sm">
      <FilterSelect
        label="Application"
        value={view.service}
        onChange={(service) => update({ service })}
        options={options.services.map((s) => ({ value: s, label: s ?? 'Unknown service' }))}
      />
      <FilterSelect
        label="Environment"
        value={view.env}
        onChange={(env) => update({ env })}
        options={options.envs.map((e) => ({ value: e, label: e ?? 'No environment' }))}
      />
      <FilterSelect
        label="Pipeline"
        value={view.pipelineId}
        onChange={(pipelineId) => update({ pipelineId })}
        options={options.pipelines.map((p) => ({ value: p.id, label: p.name }))}
      />
      {filtered && (
        <button
          onClick={() => update({ service: ALL, env: ALL, pipelineId: ALL })}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-ink-soft hover:bg-surface"
          title="Clear filters"
        >
          <FunnelX className="size-3.5" /> Clear
        </button>
      )}
      <div className="ml-auto flex items-center gap-2">
        {filtered && (
          <span className="text-xs text-muted">
            Showing {shown} of {total}
          </span>
        )}
        <label className="flex items-center gap-1.5 text-ink-soft">
          Sort by
          <select
            value={view.sort}
            onChange={(e) => update({ sort: e.target.value as BoardSort })}
            className="rounded-md border border-line bg-white px-2 py-1 text-sm"
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() => update({ direction: ascending ? 'desc' : 'asc' })}
          className="rounded-md border border-line bg-white p-1.5 text-ink-soft hover:bg-surface"
          title={sortDirectionLabel(view.sort, ascending)}
          aria-label={sortDirectionLabel(view.sort, ascending)}
        >
          {ascending ? <ArrowUpNarrowWide className="size-4" /> : <ArrowDownWideNarrow className="size-4" />}
        </button>
        {(filtered || view.sort !== 'lastSeen' || ascending) && (
          <button onClick={reset} className="rounded-md px-2 py-1 text-xs text-muted hover:bg-surface" title="Back to the default view">
            Reset
          </button>
        )}
      </div>
    </div>
  )
}

function sortDirectionLabel(sort: BoardView['sort'], ascending: boolean): string {
  if (sort === 'occurrences') return ascending ? 'Fewest first' : 'Most first'
  return ascending ? 'Oldest first' : 'Newest first'
}

function FilterSelect({
  label,
  value,
  onChange,
  options
}: {
  label: string
  value: BoardFilter
  onChange: (value: BoardFilter) => void
  options: { value: string | null; label: string }[]
}) {
  const active = value !== ALL
  // Keep a chosen value visible even after its last signature leaves the board.
  const shown = active && !options.some((o) => o.value === value) ? [...options, { value, label: value ?? 'None' }] : options
  return (
    <label className="flex items-center gap-1.5 text-ink-soft">
      {label}
      <select
        value={toOption(value)}
        onChange={(e) => onChange(fromOption(e.target.value))}
        className={`max-w-48 rounded-md border px-2 py-1 text-sm ${active ? 'border-accent-line bg-accent-soft text-accent-700' : 'border-line bg-white'}`}
      >
        <option value={ALL}>All</option>
        {shown.map((o) => (
          <option key={toOption(o.value)} value={toOption(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

function SignatureCard({ signature: s, onOpen }: { signature: SignatureSummary; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className="block w-full rounded-md border border-line bg-card p-3 text-left shadow-card hover:border-accent-line">
      <div className="mb-1 flex items-center gap-1.5 text-[11px]">
        <span className="rounded bg-accent-soft px-1.5 py-0.5 font-medium text-accent-700">{s.kind === 'finding' ? 'review finding' : (s.service ?? 'unknown service')}</span>
        {s.env && <span className="rounded bg-surface-2 px-1.5 py-0.5 text-muted">{s.env}</span>}
        {s.status === 'regression' && <span className="rounded bg-crit/12 px-1.5 py-0.5 font-medium text-[#b3302e]">regression</span>}
        {s.status === 'suspected' && <span className="rounded bg-warn/15 px-1.5 py-0.5 font-medium text-[#9a6a06]">suspected</span>}
        {s.verdict && <SeverityBadge severity={s.verdict.severity} />}
        {s.status === 'investigating' && <span className="animate-pulse text-accent">investigating</span>}
        {s.jiraKey && <span className="ml-auto rounded bg-surface-2 px-1.5 py-0.5 font-mono text-ink-soft">{s.jiraKey}</span>}
      </div>
      {s.verdict ? (
        <div className="line-clamp-2 text-sm font-medium leading-snug text-ink">{s.verdict.title}</div>
      ) : (
        <>
          {s.errorKind && <div className="truncate text-xs font-medium text-ink-soft">{s.errorKind}</div>}
          <div className="line-clamp-3 font-mono text-[11px] leading-snug text-ink">{s.normalizedMessage}</div>
        </>
      )}
      <div className="mt-2 flex items-end justify-between gap-2">
        <div className="whitespace-nowrap text-[11px] text-muted">
          <div>
            <span className="font-semibold text-ink">{compactNumber(s.occurrences)}</span> {s.occurrences === 1 ? 'time' : 'times'}
          </div>
          <div title={`Last seen ${dateTime(s.lastSeen)}`}>last {relativeTime(s.lastSeen)}</div>
          <div title={`First seen ${dateTime(s.firstSeen)}`}>created {dateTime(s.createdAt)}</div>
        </div>
        <Sparkline values={s.recentHits} width={110} height={26} />
      </div>
    </button>
  )
}

function SignatureDrawer({ signature: s, onClose, onOpenRun }: { signature: SignatureSummary; onClose: () => void; onOpenRun: (runId: string) => void }) {
  const [samples, setSamples] = useState<LogEvent[]>([])
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [chatting, setChatting] = useState(false)
  const chat = async () => {
    setError(null)
    setChatting(true)
    try {
      const run = await window.lite.signatures.chat(s.id)
      useRuns.getState().upsertRun(run)
      onOpenRun(run.id)
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    } finally {
      setChatting(false)
    }
  }
  const investigate = async () => {
    setError(null)
    setStarting(true)
    try {
      onOpenRun(await window.lite.signatures.investigate(s.id))
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    } finally {
      setStarting(false)
    }
  }
  useEffect(() => {
    void window.lite.signatures.samples(s.id).then(setSamples)
  }, [s.id])
  const setStatus = async (status: SignatureStatus) => {
    await window.lite.signatures.setStatus(s.id, status)
    onClose()
  }
  const closed = CLOSED.includes(s.status)

  return (
    <div className="fixed inset-0 z-10 flex justify-end bg-ink/10" onClick={onClose}>
      <aside className="flex h-full w-[560px] flex-col border-l border-line bg-card shadow-card" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              {s.kind === 'finding' ? 'review finding' : (s.service ?? 'unknown service')} {s.env ? `· ${s.env}` : ''} · {s.status}
              {s.verdict && <VerdictLabel verdict={s.verdict.verdict} />}
            </div>
            <div className="mt-1 font-mono text-sm text-ink">{s.normalizedMessage}</div>
          </div>
          <button onClick={onClose} className="rounded p-1 text-muted hover:bg-surface" title="Close">
            <X className="size-4" />
          </button>
        </header>
        <div className="grid grid-cols-4 gap-3 border-b border-line px-5 py-3 text-xs">
          <Fact label="Occurrences" value={compactNumber(s.occurrences)} />
          <Fact label="Created" value={dateTime(s.createdAt)} hint={relativeTime(s.createdAt)} />
          <Fact label="First seen" value={dateTime(s.firstSeen)} hint={relativeTime(s.firstSeen)} />
          <Fact label="Last seen" value={dateTime(s.lastSeen)} hint={relativeTime(s.lastSeen)} />
        </div>
        <div className="flex flex-wrap gap-2 border-b border-line px-5 py-3">
          {s.latestRunId && (
            <ActionButton onClick={() => onOpenRun(s.latestRunId!)}>
              <SquareArrowOutUpRight className="size-3.5" /> Open investigation
            </ActionButton>
          )}
          {s.status !== 'investigating' && s.kind !== 'finding' && (
            <ActionButton onClick={() => void investigate()} disabled={starting}>
              <Microscope className="size-3.5" /> {s.verdict ? 'Investigate again' : 'Investigate'}
            </ActionButton>
          )}
          <ActionButton onClick={() => void chat()} disabled={chatting}>
            <MessagesSquare className="size-3.5" /> {chatting ? 'Opening chat…' : 'Chat about this'}
          </ActionButton>
          {!closed && (
            <>
              <ActionButton onClick={() => void setStatus('resolved')}>Mark resolved</ActionButton>
              <ActionButton onClick={() => void setStatus('ignored')}>Ignore</ActionButton>
            </>
          )}
          {closed && (
            <ActionButton onClick={() => void setStatus('new')}>
              <RotateCcw className="size-3.5" /> Reopen
            </ActionButton>
          )}
        </div>
        {error && <div className="border-b border-line px-5 py-2 text-sm text-crit">{error}</div>}
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {s.jiraKey && <TicketCard ticketKey={s.jiraKey} />}
          {s.verdict && <VerdictCard verdict={s.verdict} />}
          {s.kind !== 'finding' && <div className="text-xs font-medium text-muted">Sample events ({samples.length})</div>}
          {samples.map((e) => (
            <div key={e.id} className="rounded-md border border-line bg-paper p-3 text-[11px]">
              <div className="mb-1 flex justify-between text-muted">
                <span>{new Date(e.ts).toLocaleString()}</span>
                {e.traceId && <span className="font-mono">trace {e.traceId.slice(0, 12)}…</span>}
              </div>
              {e.logger && <div className="mb-1 font-mono text-muted">{e.logger}</div>}
              <pre className="whitespace-pre-wrap break-words font-mono text-ink">{e.errorMessage}</pre>
              {e.stack.length > 0 && <pre className="mt-2 whitespace-pre-wrap font-mono text-muted">{e.stack.join('\n')}</pre>}
            </div>
          ))}
        </div>
        <footer className="border-t border-line px-5 py-2 font-mono text-[10px] text-faint">fingerprint {s.fingerprint.slice(0, 16)}</footer>
      </aside>
    </div>
  )
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="text-sm font-medium text-ink">{value}</div>
      {hint && <div className="text-muted">{hint}</div>}
    </div>
  )
}

function ActionButton({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-3 py-1.5 text-sm text-ink-soft shadow-card hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  )
}
