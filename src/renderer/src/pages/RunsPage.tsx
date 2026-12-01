import { useEffect, useMemo, useState } from 'react'
import { Eraser, ListChecks, MessageSquarePlus, Trash2 } from 'lucide-react'
import { AI_PROVIDER_LABELS, readOnlyReason, type AiProviderId } from '@shared/ai-provider'
import type { RunSummary } from '@shared/runs'
import type { SystemStatus } from '@shared/system'
import { useRuns } from '../store/runs'
import { useDrafts } from '../store/drafts'
import { StatusBadge } from '../components/StatusBadge'
import { ChatView } from '../components/chat/ChatView'
import { Composer } from '../components/chat/Composer'
import { ModelPicker } from '../components/chat/ModelPicker'
import type { ModelChoice } from '../components/chat/model-choice'
import { nextSelection } from '../components/selection'
import mascot from '../../../../resources/mascot.png'

export function RunsPage({ ready, ai, onOpenAiSettings }: { ready: boolean; ai: SystemStatus['ai']; onOpenAiSettings: () => void }) {
  const { runs, events, selectedId, select, loadRuns } = useRuns()
  const list = useMemo(() => Object.values(runs).sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? '')), [runs])
  const selected = selectedId ? runs[selectedId] : undefined
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  // Runs in the middle of a turn cannot be deleted, so they cannot be picked either.
  const pickable = useMemo(() => list.filter((r) => r.status !== 'running').map((r) => r.id), [list])
  const pickedNow = useMemo(() => pickable.filter((id) => picked.has(id)), [pickable, picked])

  useEffect(() => {
    if (ready) void loadRuns()
  }, [ready, loadRuns])

  const stopPicking = () => {
    setPicking(false)
    setPicked(new Set())
    setAnchor(null)
  }
  useEffect(() => {
    if (!picking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopPicking()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picking])

  const pick = (id: string, shift: boolean) => {
    setPicked(nextSelection(new Set(pickedNow), pickable, id, anchor, shift))
    if (!shift) setAnchor(id)
  }

  return (
    <div className="flex h-full">
      <aside className="flex w-80 shrink-0 flex-col border-r border-line bg-surface">
        <div className="border-b border-line p-3">
          <button
            onClick={() => select(null)}
            disabled={!ready}
            className="flex w-full items-center justify-center gap-2 rounded-md bg-accent px-3 py-2 font-medium text-white shadow-card hover:bg-accent-600 disabled:opacity-40"
          >
            <MessageSquarePlus className="size-4" /> New conversation
          </button>
          <CleanUp ready={ready} />
        </div>
        {picking ? (
          <SelectionBar
            picked={pickedNow}
            pickableCount={pickable.length}
            onToggleAll={() => setPicked(pickedNow.length === pickable.length ? new Set() : new Set(pickable))}
            onDone={stopPicking}
          />
        ) : (
          list.length > 0 && (
            <div className="flex justify-end border-b border-line px-3 py-1.5">
              <button
                onClick={() => setPicking(true)}
                disabled={!ready}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-soft hover:bg-surface-2 disabled:opacity-40"
                title="Select runs to delete"
              >
                <ListChecks className="size-3.5" /> Select
              </button>
            </div>
          )
        )}
        <div className="flex-1 overflow-y-auto">
          {list.map((run) =>
            picking ? (
              <PickableRow key={run.id} run={run} picked={picked.has(run.id)} disabled={run.status === 'running'} onPick={(shift) => pick(run.id, shift)} />
            ) : (
              <button
                key={run.id}
                data-run-id={run.id}
                onClick={() => select(run.id)}
                className={`block w-full border-b border-line/70 border-l-2 px-4 py-3 text-left hover:bg-surface-2 ${
                  run.id === selectedId ? 'border-l-accent bg-accent-soft hover:bg-accent-soft' : 'border-l-transparent'
                }`}
              >
                <RunRowBody run={run} activeProvider={ai.provider} />
              </button>
            )
          )}
          {list.length === 0 && <div className="p-4 text-sm text-muted">No runs yet.</div>}
        </div>
      </aside>
      <section className="min-w-0 flex-1">
        {selected ? (
          <ChatView run={selected} events={events[selected.id] ?? []} activeProvider={ai.provider} />
        ) : (
          <NewChat ready={ready} ai={ai} onOpenAiSettings={onOpenAiSettings} onStarted={(id) => select(id)} />
        )}
      </section>
    </div>
  )
}

function RunRowBody({ run, activeProvider }: { run: RunSummary; activeProvider?: AiProviderId }) {
  const readOnly = activeProvider ? readOnlyReason(run, activeProvider) : null
  return (
    <>
      <div className="truncate text-sm text-ink">{run.name}</div>
      {run.verdict && <div className="truncate text-xs text-muted">{run.verdict.title}</div>}
      <div className="mt-1 flex items-center gap-2">
        <StatusBadge status={run.status} live={run.live} />
        {run.costUsd !== null && <span className="text-[11px] text-muted">US$ {run.costUsd.toFixed(3)}</span>}
        {readOnly && (
          <span title={readOnly} className="rounded border border-line bg-card px-1.5 text-[10px] text-muted">
            {run.provider ? AI_PROVIDER_LABELS[run.provider] : ''} · Read-only
          </span>
        )}
      </div>
    </>
  )
}

/** A run in selection mode: a click picks it, shift+click picks the range from the last click. */
function PickableRow({ run, picked, disabled, onPick }: { run: RunSummary; picked: boolean; disabled: boolean; onPick: (shift: boolean) => void }) {
  return (
    <label
      data-run-id={run.id}
      onClick={(e) => {
        e.preventDefault()
        if (!disabled) onPick(e.shiftKey)
      }}
      title={disabled ? 'Stop this run before deleting it' : undefined}
      className={`flex w-full select-none items-start gap-3 border-b border-line/70 border-l-2 px-4 py-3 text-left ${
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
      } ${picked ? 'border-l-accent bg-accent-soft' : `border-l-transparent ${disabled ? '' : 'hover:bg-surface-2'}`}`}
    >
      <input type="checkbox" checked={picked} disabled={disabled} readOnly className="mt-1 size-4 shrink-0 accent-accent" aria-label={`Select ${run.name}`} />
      <div className="min-w-0 flex-1">
        <RunRowBody run={run} />
      </div>
    </label>
  )
}

/** Shown while picking runs: select all, how many are picked, and delete them after a confirmation. */
function SelectionBar(props: { picked: string[]; pickableCount: number; onToggleAll: () => void; onDone: () => void }) {
  const { picked, pickableCount, onToggleAll, onDone } = props
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const count = picked.length
  const noun = (n: number) => (n === 1 ? 'run' : 'runs')
  useEffect(() => {
    if (count === 0) setConfirming(false)
  }, [count])

  const remove = async () => {
    setBusy(true)
    try {
      const { removed, skipped } = await window.lite.runs.removeMany(picked)
      setConfirming(false)
      if (skipped === 0) return onDone()
      setMessage(`Deleted ${removed} ${noun(removed)}. ${skipped} ${skipped === 1 ? 'was' : 'were'} running and stayed.`)
    } catch (e) {
      setMessage(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-b border-line bg-card px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-ink-soft">
          <input
            type="checkbox"
            checked={pickableCount > 0 && count === pickableCount}
            ref={(el) => {
              if (el) el.indeterminate = count > 0 && count < pickableCount
            }}
            onChange={onToggleAll}
            disabled={pickableCount === 0}
            className="size-4 accent-accent"
            aria-label="Select all runs"
          />
          {count === 0 ? 'Select all' : `${count} selected`}
        </label>
        <div className="ml-auto flex items-center gap-1">
          {!confirming && (
            <button
              onClick={() => setConfirming(true)}
              disabled={count === 0}
              className="flex items-center gap-1 rounded-md px-2 py-1 font-medium text-crit hover:bg-surface-2 disabled:opacity-40"
              title="Delete the selected runs"
            >
              <Trash2 className="size-3.5" /> Delete
            </button>
          )}
          <button onClick={onDone} className="rounded-md px-2 py-1 text-ink-soft hover:bg-surface-2">
            Done
          </button>
        </div>
      </div>
      {confirming && (
        <div className="mt-2 flex items-center gap-1 rounded-md border border-line bg-surface p-2">
          <span className="mr-auto text-ink-soft">
            Delete {count} {noun(count)} and their history?
          </span>
          <button onClick={() => void remove()} disabled={busy} className="rounded-md bg-crit px-2 py-1 font-medium text-white hover:opacity-90 disabled:opacity-60">
            {busy ? 'Deleting…' : `Delete ${count}`}
          </button>
          <button onClick={() => setConfirming(false)} disabled={busy} className="rounded-md border border-line px-2 py-1 text-ink-soft hover:bg-card">
            Cancel
          </button>
        </div>
      )}
      {message && <div className="mt-1 text-muted">{message}</div>}
      {!confirming && !message && <div className="mt-1 text-[11px] text-faint">Click to pick, shift+click for a range. Running runs cannot be picked.</div>}
    </div>
  )
}

const CLEANUP_OPTIONS = [
  { days: 1, label: 'older than 1 day' },
  { days: 7, label: 'older than 7 days' },
  { days: 30, label: 'older than 30 days' }
]

/** Deletes finished runs older than N days. Open runs (running, queued, waiting for you) stay. */
function CleanUp({ ready }: { ready: boolean }) {
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const run = async (days: number, label: string) => {
    setOpen(false)
    const removed = await window.lite.runs.removeFinishedBefore(days)
    setMessage(removed === 0 ? `No finished runs ${label}.` : `Deleted ${removed} finished ${removed === 1 ? 'run' : 'runs'} ${label}.`)
    setTimeout(() => setMessage(null), 4000)
  }
  return (
    <div className="relative mt-2">
      <button
        onClick={() => setOpen(!open)}
        disabled={!ready}
        className="flex w-full items-center justify-center gap-2 rounded-md border border-line bg-card px-3 py-1.5 text-sm text-ink-soft hover:bg-surface-2 disabled:opacity-40"
      >
        <Eraser className="size-4" /> Clean up old runs
      </button>
      {open && (
        <div className="absolute inset-x-0 top-full z-10 mt-1 rounded-md border border-line bg-card p-1 shadow-card">
          <div className="px-2 py-1 text-[11px] text-muted">Delete finished runs. Open runs stay.</div>
          {CLEANUP_OPTIONS.map((o) => (
            <button key={o.days} onClick={() => void run(o.days, o.label)} className="block w-full rounded px-2 py-1.5 text-left text-sm text-ink-soft hover:bg-surface">
              {o.label}
            </button>
          ))}
        </div>
      )}
      {message && <div className="mt-1 text-center text-xs text-muted">{message}</div>}
    </div>
  )
}

function NewChat({ ready, ai, onOpenAiSettings, onStarted }: { ready: boolean; ai: SystemStatus['ai']; onOpenAiSettings: () => void; onStarted: (id: string) => void }) {
  const providerLabel = AI_PROVIDER_LABELS[ai.provider]
  const aiReady = ai.state === 'ok'
  const defaultModel = ai.defaultModel
  // The model picker lists Claude Code's models. Other providers start with their own default until story 003, slice C.
  const prompt = useDrafts((s) => s.drafts['new'] ?? '')
  const setPrompt = (text: string) => useDrafts.getState().setDraft('new', text)
  const [choice, setChoice] = useState<ModelChoice>({ model: '', effort: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const start = async () => {
    if (!prompt.trim() || busy || !ready || !aiReady) return
    setBusy(true)
    setError(null)
    try {
      const run = await window.lite.runs.startChat({
        prompt: prompt.trim(),
        ...(choice.model ? { model: choice.model } : {}),
        ...(choice.effort ? { effort: choice.effort } : {})
      })
      useRuns.getState().upsertRun(run)
      onStarted(run.id)
      setPrompt('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col justify-center gap-5 p-8">
      <div className="text-center">
        <img src={mascot} alt="" draggable={false} className="mx-auto mb-2 size-40 select-none" />
        <h1 className="text-2xl font-semibold tracking-tight">What should we look into?</h1>
        <p className="mt-1.5 text-sm text-muted">Runs on this machine's {providerLabel}, from the app folder, with your MCP servers and skills. Saved and resumable.</p>
      </div>
      <Composer
        value={prompt}
        onChange={setPrompt}
        onSend={() => void start()}
        canSend={ready && aiReady && !busy && !!prompt.trim()}
        blockedReason={!ready ? 'The environment is not ready yet' : !aiReady ? `${providerLabel} is not ready` : busy ? 'Starting…' : 'Write a message first'}
        placeholder="e.g. Watch the AAA service I just deployed and open a Jira ticket when you find a new bug"
        autoFocus
        minRows={3}
        left={<span className="truncate px-2 text-xs text-faint">{busy ? 'Starting…' : 'Enter to send · Shift+Enter for a new line'}</span>}
        {...(ai.provider === 'claude-code' ? { right: <ModelPicker value={choice} onChange={setChoice} {...(defaultModel ? { defaultModel } : {})} /> } : {})}
      />
      {!ready && <div className="text-center text-sm text-[#9a6a06]">The environment is not ready yet. See Settings.</div>}
      {ready && !aiReady && (
        <div className="text-center text-sm text-[#9a6a06]">
          {ai.detail}{' '}
          <button onClick={onOpenAiSettings} className="font-medium underline underline-offset-2">
            Open AI provider settings
          </button>
        </div>
      )}
      {error && <div className="text-center text-sm text-crit">{error}</div>}
    </div>
  )
}
