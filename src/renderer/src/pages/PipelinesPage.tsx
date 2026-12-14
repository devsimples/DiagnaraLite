import { useCallback, useEffect, useMemo, useState } from 'react'
import { Pause, Play, Plus, RefreshCw, Save, Trash2 } from 'lucide-react'
import type { PipelineSummary, PipelineValidation, TickSummary } from '@shared/pipelines'
import type { ReviewSummary } from '@shared/reviews'
import { relativeTime } from '../components/format'
import { CodeEditor } from '../components/editor/CodeEditor'
import { InlineRename } from '../components/InlineRename'
import { pipelineActivity, type ActivityState } from '../components/pipeline-activity'
import { problemMarkers } from '../components/editor/yaml-ranges'
import { ProviderBadge, StateBadge } from '../components/LogSourcesSection'
import { isLogSourceDown, type LogSourceView } from '@shared/log-sources'

/** A new pipeline reads from the first log source in Settings, with the query syntax of its provider. */
const template = (source: LogSourceView | undefined) => `version: 1
name: my-service-errors
description: Watch new errors of my service
source:
  connection: ${source?.name ?? 'datadog-prod'}   # a log source from Settings > Log sources
${
  source?.entry.provider === 'newrelic'
    ? `  event_type: Log                 # Log or TransactionError
  query: "service.name = 'my-service' AND level = 'ERROR'"   # NRQL condition only`
    : '  query: "service:my-service env:prod status:error"'
}
  interval: 2m
  lookback: 10m
# Errors seen before this moment are treated as known and never investigated.
# baseline:
#   since: "2026-11-18T09:00:00-03:00"
#   window: 24h
dedup:
  fields: [service, env, error_kind]
  stack_frames: 3
limits:
  max_new_signatures_per_tick: 5
`

const ACTIVITY_TONE: Record<ActivityState, string> = {
  running: 'bg-accent-soft text-accent-700',
  idle: 'bg-ok/12 text-[#0d7a4d]',
  late: 'bg-warn/15 text-[#9a6a06]',
  draft: 'bg-surface-2 text-muted',
  paused: 'bg-warn/15 text-[#9a6a06]',
  error: 'bg-crit/12 text-[#b3302e]'
}

const ACTIVITY_HINT: Record<ActivityState, string> = {
  running: 'Working right now',
  idle: 'Active, waiting for its next run',
  late: 'Active, but it has not polled for more than two intervals. Check its log source in Settings.',
  draft: 'Draft: not activated yet',
  paused: 'Paused: it does not run until you start it',
  error: 'Stopped by an error'
}

function ActivityBadge({ pipeline }: { pipeline: PipelineSummary }) {
  const { state, label } = pipelineActivity(pipeline, new Date())
  return (
    <span title={ACTIVITY_HINT[state]} className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${ACTIVITY_TONE[state]}`}>
      {state === 'running' && <span className="size-1.5 animate-pulse rounded-full bg-accent-bright" />}
      {label}
    </span>
  )
}

export function PipelinesPage({ ready, logSources, onOpenSources }: { ready: boolean; logSources: LogSourceView[]; onOpenSources: () => void }) {
  const [pipelines, setPipelines] = useState<PipelineSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  const load = useCallback(async () => setPipelines(await window.lite.pipelines.list()), [])
  useEffect(() => {
    if (!ready) return
    void load()
    const off = window.lite.pipelines.onChanged(() => void load())
    const timer = setInterval(() => void load(), 30_000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [ready, load])

  const selected = pipelines.find((p) => p.id === selectedId)

  return (
    <div className="flex h-full">
      <aside className="flex w-80 shrink-0 flex-col border-r border-line bg-surface">
        <div className="border-b border-line p-3">
          <button
            disabled={!ready}
            onClick={() => {
              setCreating(true)
              setSelectedId(null)
            }}
            className="flex w-full items-center justify-center gap-2 rounded-md bg-accent px-3 py-2 font-medium text-white shadow-card hover:bg-accent-600 disabled:opacity-40"
          >
            <Plus className="size-4" /> New pipeline
          </button>
        </div>
        <div className="flex-1 overflow-y-auto">
          {pipelines.map((p) => (
            <button
              key={p.id}
              data-pipeline-id={p.id}
              onClick={() => {
                setSelectedId(p.id)
                setCreating(false)
              }}
              className={`block w-full border-b border-l-2 border-line/70 px-4 py-3 text-left hover:bg-surface-2 ${p.id === selectedId ? 'border-l-accent bg-accent-soft hover:bg-accent-soft' : 'border-l-transparent'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-ink">{p.name}</span>
                <ActivityBadge pipeline={p} />
              </div>
              {p.connection && <SourceLine connection={p.connection} source={logSources.find((s) => s.name === p.connection)} />}
              {p.query && <div className="mt-1 truncate font-mono text-[11px] text-muted">{p.query}</div>}
              {p.kind === 'review' ? (
                <div className="mt-1 text-[11px] text-faint">
                  review · <span className="font-mono">{p.schedule}</span>
                  {p.nextRunAt ? ` · next ${relativeTime(p.nextRunAt)}` : ''}
                </div>
              ) : (
                <TickLine tick={p.lastTick} nextRunAt={p.nextRunAt} />
              )}
            </button>
          ))}
          {pipelines.length === 0 && <div className="p-4 text-sm text-muted">No pipelines yet.</div>}
          {logSources.length === 0 && (
            <div className="m-3 rounded-md border border-dashed border-line bg-card p-3 text-xs text-muted">
              Pipelines read logs from a log source.{' '}
              <button onClick={onOpenSources} className="font-medium text-accent-700 underline">
                Add one in Settings
              </button>
            </div>
          )}
        </div>
      </aside>
      <section className="min-w-0 flex-1 overflow-y-auto">
        {creating ? (
          <PipelineEditor
            key="new"
            initialYaml={template(logSources.find((s) => !s.implicit))}
            onSaved={(p) => {
              setCreating(false)
              setSelectedId(p.id)
              void load()
            }}
          />
        ) : selected ? (
          <PipelineEditor key={selected.id} pipeline={selected} initialYaml={selected.yaml} onSaved={() => void load()} onDeleted={() => setSelectedId(null)} />
        ) : (
          <div className="grid h-full place-items-center text-sm text-muted">Select a pipeline or create a new one.</div>
        )}
      </section>
    </div>
  )
}

function TickLine({ tick, nextRunAt }: { tick: TickSummary | null; nextRunAt: string | null }) {
  if (!tick) return <div className="mt-1 text-[11px] text-faint">never ran{nextRunAt ? ` · next ${relativeTime(nextRunAt)}` : ''}</div>
  return (
    <div className={`mt-1 text-[11px] ${tick.error ? 'text-crit' : 'text-muted'}`}>
      {tick.error ? `failed ${relativeTime(tick.startedAt)}` : `ran ${relativeTime(tick.startedAt)} · ${tick.eventsFetched} events · ${tick.newSignatures} new`}
      {nextRunAt ? ` · next ${relativeTime(nextRunAt)}` : ''}
    </div>
  )
}

function PipelineEditor(props: { pipeline?: PipelineSummary; initialYaml: string; onSaved: (p: PipelineSummary) => void; onDeleted?: () => void }) {
  const { pipeline } = props
  const [yaml, setYaml] = useState(props.initialYaml)
  const [validation, setValidation] = useState<PipelineValidation>({ ok: true, errors: [] })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ticks, setTicks] = useState<TickSummary[]>([])
  const [reviews, setReviews] = useState<ReviewSummary[]>([])
  const dirty = yaml !== props.initialYaml
  const markers = useMemo(() => problemMarkers(yaml, validation.errors), [yaml, validation])

  useEffect(() => {
    const t = setTimeout(() => void window.lite.pipelines.validate(yaml).then(setValidation), 250)
    return () => clearTimeout(t)
  }, [yaml])

  useEffect(() => {
    if (!pipeline) return
    if (pipeline.kind === 'review') {
      const load = () => void window.lite.reviews.list(pipeline.id).then(setReviews)
      load()
      return window.lite.reviews.onChanged(load)
    }
    void window.lite.pipelines.ticks(pipeline.id).then(setTicks)
    return undefined
  }, [pipeline, pipeline?.lastTick?.id])

  const act = async (label: string, work: () => Promise<unknown>) => {
    setBusy(label)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    } finally {
      setBusy(null)
    }
  }

  const save = () =>
    act('save', async () => {
      const saved = pipeline ? await window.lite.pipelines.update(pipeline.id, yaml) : await window.lite.pipelines.create(yaml)
      props.onSaved(saved)
    })

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {pipeline ? (
            <h1>
              <InlineRename
                itemKey={pipeline.id}
                value={pipeline.name}
                className="text-xl font-semibold tracking-tight"
                disabledReason={dirty ? 'Save or discard your changes before renaming' : undefined}
                onError={setError}
                onRename={async (name) => {
                  setError(null)
                  const renamed = await window.lite.pipelines.rename(pipeline.id, name)
                  setYaml(renamed.yaml)
                  props.onSaved(renamed)
                }}
              />
            </h1>
          ) : (
            <h1 className="text-xl font-semibold tracking-tight">New pipeline</h1>
          )}
          {pipeline?.description && <p className="text-sm text-muted">{pipeline.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <ToolbarButton primary disabled={!validation.ok || (!dirty && !!pipeline) || !!busy} onClick={() => void save()}>
            <Save className="size-3.5" /> {pipeline ? 'Save changes' : 'Create draft'}
          </ToolbarButton>
          {pipeline && pipeline.status !== 'active' && (
            <ToolbarButton disabled={dirty || !!busy} onClick={() => void act('activate', () => window.lite.pipelines.activate(pipeline.id))}>
              <Play className="size-3.5" /> {busy === 'activate' ? 'Activating…' : 'Activate'}
            </ToolbarButton>
          )}
          {pipeline?.status === 'active' && (
            <ToolbarButton disabled={!!busy} onClick={() => void act('pause', () => window.lite.pipelines.pause(pipeline.id))}>
              <Pause className="size-3.5" /> Pause
            </ToolbarButton>
          )}
          {pipeline && (
            <ToolbarButton disabled={dirty || !!busy} onClick={() => void act('run', () => window.lite.pipelines.runNow(pipeline.id))}>
              <RefreshCw className={`size-3.5 ${busy === 'run' ? 'animate-spin' : ''}`} /> {pipeline.kind === 'review' ? 'Run review now' : 'Run now'}
            </ToolbarButton>
          )}
          {pipeline && (
            <ToolbarButton
              disabled={!!busy}
              onClick={() => {
                if (confirm(`Delete pipeline ${pipeline.name}? Its ticks are deleted too. Error signatures are kept.`))
                  void act('delete', async () => {
                    await window.lite.pipelines.remove(pipeline.id)
                    props.onDeleted?.()
                  })
              }}
            >
              <Trash2 className="size-3.5" /> Delete
            </ToolbarButton>
          )}
        </div>
      </div>

      {error && <div className="rounded-md border border-crit/40 bg-crit/8 px-3 py-2 text-sm text-[#b3302e]">{error}</div>}

      <div className="overflow-hidden rounded-lg border border-line bg-white shadow-card focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft">
        <CodeEditor label="Pipeline YAML" language="yaml" value={yaml} onChange={setYaml} problems={markers} />
        <div className={`border-t px-4 py-2 text-xs ${validation.ok ? 'border-line bg-surface text-[#0d7a4d]' : 'border-crit/30 bg-crit/8 text-[#b3302e]'}`}>
          {validation.ok ? 'Valid pipeline' : validation.errors.map((e) => `${e.path}: ${e.message}`).join(' · ')}
        </div>
      </div>

      {pipeline?.kind === 'review' && (
        <div>
          <h2 className="mb-2 text-sm font-medium text-muted">Recent reviews</h2>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr className="[&_th]:border-b [&_th]:border-line [&_th]:py-1.5 [&_th]:font-medium">
                <th>Started</th>
                <th>Status</th>
                <th>Findings</th>
              </tr>
            </thead>
            <tbody className="[&_td]:border-b [&_td]:border-line [&_td]:py-1.5">
              {reviews.map((r) => (
                <tr key={r.id}>
                  <td title={new Date(r.createdAt).toLocaleString()}>{relativeTime(r.createdAt)}</td>
                  <td className={r.status === 'failed' ? 'text-crit' : r.status === 'done' ? 'text-[#0d7a4d]' : 'text-muted'}>{r.error ?? r.status.replace(/_/g, ' ')}</td>
                  <td>{r.result ? `${r.result.findings.length} (${r.result.findings.filter((f) => f.status === 'proven').length} proven)` : '–'}</td>
                </tr>
              ))}
              {reviews.length === 0 && (
                <tr>
                  <td colSpan={3} className="text-muted">
                    No reviews yet. Activate the pipeline to follow its schedule, or run a review now. The Reviews page shows each report.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {pipeline && pipeline.kind !== 'review' && (
        <div>
          <h2 className="mb-2 text-sm font-medium text-muted">Recent polls</h2>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr className="[&_th]:border-b [&_th]:border-line [&_th]:py-1.5 [&_th]:font-medium">
                <th>Started</th>
                <th>Events</th>
                <th>New signatures</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody className="[&_td]:border-b [&_td]:border-line [&_td]:py-1.5">
              {ticks.map((t) => (
                <tr key={t.id}>
                  <td title={new Date(t.startedAt).toLocaleString()}>{relativeTime(t.startedAt)}</td>
                  <td>{t.eventsFetched}</td>
                  <td>{t.newSignatures}</td>
                  <td className={t.error ? 'text-crit' : t.finishedAt ? 'text-[#0d7a4d]' : 'text-muted'}>{t.error ?? (t.finishedAt ? 'ok' : 'running')}</td>
                </tr>
              ))}
              {ticks.length === 0 && (
                <tr>
                  <td colSpan={4} className="text-muted">
                    No polls yet. Activate the pipeline or run it now.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function ToolbarButton(props: { onClick: () => void; disabled?: boolean; primary?: boolean; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm shadow-card disabled:opacity-40 ${
        props.primary ? 'bg-accent text-white hover:bg-accent-600' : 'border border-line bg-card text-ink-soft hover:bg-surface'
      }`}
    >
      {props.children}
    </button>
  )
}

/** The log source of a pipeline in the list, with its state when it cannot be read. */
function SourceLine({ connection, source }: { connection: string; source: LogSourceView | undefined }) {
  return (
    <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
      {source && <ProviderBadge provider={source.entry.provider} small />}
      <span className="truncate font-mono">{connection}</span>
      {!source && <span className="text-crit">not in Settings</span>}
      {source && isLogSourceDown(source.state) && <StateBadge state={source.state} />}
    </div>
  )
}
