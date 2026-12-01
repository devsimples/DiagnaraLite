import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowRight, Bug, CircleDollarSign, Microscope, RefreshCw, Ticket, Workflow, type LucideIcon } from 'lucide-react'
import type { DashboardPipeline, DashboardStats } from '@shared/dashboard'
import type { PipelineStatus } from '@shared/pipelines'
import { BOARD_COLUMNS } from '@shared/signals'
import type { Verdict } from '@shared/verdict'
import { BarChart, BarList } from '../components/BarChart'
import { StatusBadge } from '../components/StatusBadge'
import { compactNumber, relativeTime } from '../components/format'

export type DashboardTarget = 'board' | 'pipelines' | 'runs'

const VERDICTS: { key: Verdict['verdict']; label: string }[] = [
  { key: 'bug', label: 'Bug' },
  { key: 'not_a_bug', label: 'Not a bug' },
  { key: 'duplicate', label: 'Duplicate' },
  { key: 'inconclusive', label: 'Inconclusive' }
]

/** Refreshes at most this often when change events arrive in bursts, for example while a run streams. */
const DEBOUNCE_MS = 1500
const POLL_MS = 60_000

export function DashboardPage({ ready, onNavigate, onOpenRun }: { ready: boolean; onNavigate: (target: DashboardTarget) => void; onOpenRun: (runId: string) => void }) {
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, setClock] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async () => {
    try {
      setStats(await window.lite.dashboard.stats())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }, [])

  useEffect(() => {
    if (!ready) return
    void load()
    const soon = () => {
      if (timer.current) return
      timer.current = setTimeout(() => {
        timer.current = null
        void load()
      }, DEBOUNCE_MS)
    }
    const offs = [window.lite.signatures.onChanged(soon), window.lite.pipelines.onChanged(soon), window.lite.runs.onUpdated(soon), window.lite.runs.onDeleted(soon)]
    const poll = setInterval(() => {
      setClock((c) => c + 1)
      void load()
    }, POLL_MS)
    return () => {
      offs.forEach((off) => off())
      clearInterval(poll)
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
  }, [ready, load])

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-line bg-card px-6 py-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
          <p className="text-sm text-muted">{stats ? `Updated ${relativeTime(stats.generatedAt)}` : 'What your pipelines and investigations are doing'}</p>
        </div>
        <button
          onClick={() => void load()}
          disabled={!ready}
          className="flex items-center gap-1.5 rounded-md border border-line bg-card px-3 py-1.5 text-sm text-ink-soft hover:border-accent-line hover:text-ink disabled:opacity-50"
        >
          <RefreshCw className="size-3.5" /> Refresh
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {!ready && <Notice>The environment is still starting. Open Settings to see which check is pending.</Notice>}
        {error && <Notice tone="crit">{error}</Notice>}
        {ready && stats && <Dashboard stats={stats} onNavigate={onNavigate} onOpenRun={onOpenRun} />}
      </div>
    </div>
  )
}

function Dashboard({ stats: s, onNavigate, onOpenRun }: { stats: DashboardStats; onNavigate: (target: DashboardTarget) => void; onOpenRun: (runId: string) => void }) {
  const sig = (statuses: readonly string[]) => statuses.reduce((n, st) => n + (s.signatureStatuses[st as keyof typeof s.signatureStatuses] ?? 0), 0)
  const inv = s.investigations.statuses
  const newErrors = sig(['new', 'regression'])
  const regressions = s.signatureStatuses.regression ?? 0
  const activeInvestigations = (inv.running ?? 0) + (inv.queued ?? 0)
  const active = s.pipelines.filter((p) => p.status === 'active').length
  const failing = s.pipelines.filter((p) => p.status === 'error' || (p.status === 'active' && p.lastError)).length
  const errors24h = s.hourlyOccurrences.reduce((n, h) => n + h.count, 0)
  const new14d = s.dailyNewSignatures.reduce((n, d) => n + d.count, 0)

  if (s.pipelines.length === 0) {
    return (
      <Notice>
        No pipelines yet. Ask for one in a Runs chat, for example "create a Datadog pipeline for orders-service", or add it on the{' '}
        <button className="font-medium text-accent-700 underline" onClick={() => onNavigate('pipelines')}>Pipelines</button> page.
      </Notice>
    )
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Tile icon={Bug} label="New errors" value={newErrors} hint={regressions > 0 ? `${regressions} ${regressions === 1 ? 'regression' : 'regressions'}` : 'waiting for triage'} onClick={() => onNavigate('board')} />
        <Tile icon={Microscope} label="Investigating" value={activeInvestigations} hint={`${s.investigations.last7d} started in 7 days`} onClick={() => onNavigate('runs')} />
        <Tile
          icon={AlertTriangle}
          label="Needs you"
          value={s.attention.length}
          hint={s.attention.length > 0 ? 'questions and reviews' : 'nothing waiting'}
          tone={s.attention.length > 0 ? 'warn' : undefined}
          onClick={() => onNavigate('runs')}
        />
        <Tile icon={Ticket} label="Ticketed" value={s.ticketed} hint="signatures with a ticket" onClick={() => onNavigate('board')} />
        <Tile
          icon={Workflow}
          label="Active pipelines"
          value={active}
          hint={failing > 0 ? `${failing} failing` : `of ${s.pipelines.length}`}
          tone={failing > 0 ? 'crit' : undefined}
          onClick={() => onNavigate('pipelines')}
        />
        <Tile icon={CircleDollarSign} label="Claude cost, 7 days" value={`US$ ${s.costUsd.last7d.toFixed(2)}`} hint={`US$ ${s.costUsd.last30d.toFixed(2)} in 30 days`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Error occurrences, last 24 hours" aside={`${compactNumber(errors24h)} total`}>
          <BarChart
            ariaLabel="Error occurrences per hour, last 24 hours"
            bars={s.hourlyOccurrences.map((h, i) => {
              const d = new Date(h.start)
              const hour = `${String(d.getHours()).padStart(2, '0')}:00`
              return { label: hour, tooltip: `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${hour}`, value: h.count, showLabel: i % 6 === 0 }
            })}
          />
        </Panel>
        <Panel title="New signatures per day, last 14 days" aside={`${new14d} total`}>
          <BarChart
            ariaLabel="New error signatures per day, last 14 days"
            bars={s.dailyNewSignatures.map((d, i) => {
              const label = new Date(`${d.day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
              return { label, tooltip: label, value: d.count, showLabel: i % 3 === 1 || i === s.dailyNewSignatures.length - 1 }
            })}
          />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Board" aside={<LinkButton onClick={() => onNavigate('board')}>Open</LinkButton>}>
          <BarList
            emptyText="No signatures yet"
            items={[
              ...BOARD_COLUMNS.map((c) => ({ label: c.title, value: sig(c.statuses) })),
              { label: 'Known before deploy', value: s.signatureStatuses.baseline ?? 0, muted: true }
            ]}
          />
        </Panel>
        <Panel title="Investigation verdicts">
          <BarList emptyText="No finished investigations yet" items={VERDICTS.map((v) => ({ label: v.label, value: s.verdicts[v.key] ?? 0 }))} />
        </Panel>
        <Panel title="Noisiest services, last 24 hours">
          <BarList
            emptyText="No errors in the last 24 hours"
            items={s.topServices.map((t) => ({ label: t.service, value: t.occurrences, hint: `${t.signatures} ${t.signatures === 1 ? 'signature' : 'signatures'}` }))}
          />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel title="Needs you" className="lg:col-span-2">
          {s.attention.length === 0 ? (
            <div className="py-6 text-center text-xs text-faint">No run is waiting for you</div>
          ) : (
            <ul className="-mx-2">
              {s.attention.map((r) => (
                <li key={r.id}>
                  <button onClick={() => onOpenRun(r.id)} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-surface">
                    <span className="min-w-0 flex-1 truncate text-sm text-ink">{r.name}</span>
                    <StatusBadge status={r.status} />
                    <span className="w-14 shrink-0 text-right text-[11px] text-muted">{relativeTime(r.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Pipelines, last 24 hours" className="lg:col-span-3" aside={<LinkButton onClick={() => onNavigate('pipelines')}>Open</LinkButton>}>
          <PipelineTable pipelines={s.pipelines} />
        </Panel>
      </div>
    </div>
  )
}

function PipelineTable({ pipelines }: { pipelines: DashboardPipeline[] }) {
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-muted">
          <th className="pb-2 font-medium">Name</th>
          <th className="pb-2 font-medium">Last tick</th>
          <th className="pb-2 text-right font-medium">Ticks</th>
          <th className="pb-2 text-right font-medium">Events</th>
          <th className="pb-2 text-right font-medium">New</th>
          <th className="pb-2 text-right font-medium">Failed</th>
        </tr>
      </thead>
      <tbody>
        {pipelines.map((p) => (
          <tr key={p.id} className="border-t border-line/70 align-top">
            <td className="py-2 pr-2">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-medium text-ink">{p.name}</span>
                <PipelineStatusPill status={p.status} />
              </div>
              {p.lastError && <div className="mt-0.5 line-clamp-1 text-[11px] text-[#b3302e]" title={p.lastError}>{p.lastError}</div>}
            </td>
            <td className="py-2 text-muted">{relativeTime(p.lastTickAt)}</td>
            <td className="py-2 text-right tabular-nums text-ink">{p.ticks24h}</td>
            <td className="py-2 text-right tabular-nums text-ink">{compactNumber(p.events24h)}</td>
            <td className="py-2 text-right tabular-nums text-ink">{p.newSignatures24h}</td>
            <td className={`py-2 text-right tabular-nums ${p.failedTicks24h > 0 ? 'font-semibold text-[#b3302e]' : 'text-ink'}`}>{p.failedTicks24h}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const PIPELINE_TONES: Record<PipelineStatus, string> = {
  active: 'bg-ok/12 text-[#0d7a4d]',
  paused: 'bg-surface-2 text-muted',
  draft: 'bg-surface-2 text-muted',
  error: 'bg-crit/12 text-[#b3302e]'
}

function PipelineStatusPill({ status }: { status: PipelineStatus }) {
  return <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${PIPELINE_TONES[status]}`}>{status}</span>
}

function Tile(props: { icon: LucideIcon; label: string; value: number | string; hint: string; tone?: 'warn' | 'crit'; onClick?: () => void }) {
  const Icon = props.icon
  const toneText = props.tone === 'crit' ? 'text-[#b3302e]' : props.tone === 'warn' ? 'text-[#9a6a06]' : 'text-muted'
  const body = (
    <>
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <Icon className="size-3.5" />
        {props.label}
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-ink">
        {typeof props.value === 'number' ? compactNumber(props.value) : props.value}
      </div>
      <div className={`mt-0.5 truncate text-[11px] ${toneText}`}>{props.hint}</div>
    </>
  )
  const base = 'rounded-lg border bg-card p-4 text-left shadow-card'
  const border = props.tone === 'crit' ? 'border-crit/40' : props.tone === 'warn' ? 'border-warn/50' : 'border-line'
  return props.onClick ? (
    <button onClick={props.onClick} className={`${base} ${border} hover:border-accent-line`}>{body}</button>
  ) : (
    <div className={`${base} ${border}`}>{body}</div>
  )
}

function Panel({ title, aside, className = '', children }: { title: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`rounded-lg border border-line bg-card p-4 shadow-card ${className}`}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-ink">{title}</h2>
        {aside && <div className="text-xs text-muted">{aside}</div>}
      </div>
      {children}
    </section>
  )
}

function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className="flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline">
      {children} <ArrowRight className="size-3" />
    </button>
  )
}

function Notice({ children, tone }: { children: ReactNode; tone?: 'crit' }) {
  return (
    <div className={`mx-auto mb-4 max-w-6xl rounded-lg border px-4 py-3 text-sm ${tone === 'crit' ? 'border-crit/40 bg-crit/5 text-[#b3302e]' : 'border-line bg-card text-ink-soft'}`}>
      {children}
    </div>
  )
}
