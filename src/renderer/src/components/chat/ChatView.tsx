import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, HandHelping, Trash2, Wrench } from 'lucide-react'
import { chatItemsFromEvent, type ChatItem } from '@shared/chat'
import { AI_PROVIDER_LABELS, readOnlyReason, type AiProviderId } from '@shared/ai-provider'
import type { RunEventRecord, RunSummary } from '@shared/runs'
import { InlineRename } from '../InlineRename'
import { StatusBadge } from '../StatusBadge'
import { TicketCard } from '../TicketCard'
import { VerdictCard } from '../VerdictCard'
import { DeniedTools } from './DeniedTools'
import { Composer } from './Composer'
import { useDrafts } from '../../store/drafts'
import { SessionModelBadge } from './ModelPicker'
import { PipelineReviewCard } from './PipelineReviewCard'
import { reviewedPipelineId } from './pipeline-card'

type ToolPair = Extract<ChatItem, { kind: 'tool_use' }> & { result?: Extract<ChatItem, { kind: 'tool_result' }> }
type Row = Exclude<ChatItem, { kind: 'tool_use' } | { kind: 'tool_result' }> | ToolPair

const REQUEST_HUMAN_TOOL = 'mcp__diagnara-lite__request_human'
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function buildRows(events: RunEventRecord[]): Row[] {
  const rows: Row[] = []
  const tools = new Map<string, ToolPair>()
  for (const event of events) {
    for (const item of chatItemsFromEvent(event.payload)) {
      if (item.kind === 'tool_use') {
        const pair: ToolPair = { ...item }
        tools.set(item.id, pair)
        rows.push(pair)
      } else if (item.kind === 'tool_result') {
        const pair = tools.get(item.toolUseId)
        if (pair) pair.result = item
      } else {
        rows.push(item)
      }
    }
  }
  return rows
}

export function ChatView({ run, events, activeProvider }: { run: RunSummary; events: RunEventRecord[]; activeProvider: AiProviderId }) {
  const readOnly = readOnlyReason(run, activeProvider)
  const rows = useMemo(() => buildRows(events), [events])
  const draft = useDrafts((s) => s.drafts[run.id] ?? '')
  const setDraft = (text: string) => useDrafts.getState().setDraft(run.id, text)
  const [error, setError] = useState<string | null>(null)
  const bottom = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth' })
  }, [rows.length])

  const submit = async () => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    setError(null)
    try {
      await window.lite.runs.send(run.id, text)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setDraft(text)
    }
  }

  return (
    <div className="flex h-full flex-col bg-paper">
      <header className="flex items-center justify-between gap-4 border-b border-line bg-card px-5 py-3">
        <div className="min-w-0">
          <InlineRename itemKey={run.id} value={run.name} onRename={(name) => window.lite.runs.rename(run.id, name)} onError={setError} />
          <div className="truncate font-mono text-[11px] text-muted">
            session {run.id} · {run.cwd}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 text-xs text-muted">
          {run.costUsd !== null && <span>US$ {run.costUsd.toFixed(4)}</span>}
          {run.turns !== null && <span>{plural(run.turns, 'turn')}</span>}
          <StatusBadge status={run.status} live={run.live} />
          {run.status !== 'running' && <DeleteRunButton runId={run.id} onError={setError} />}
        </div>
      </header>

      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {rows.length === 0 && <div className="text-muted">Waiting for {AI_PROVIDER_LABELS[run.provider ?? activeProvider]}'s first reply…</div>}
        {rows.map((row, i) => (
          <RowView key={i} row={row} />
        ))}
        {run.verdict && <VerdictCard verdict={run.verdict} />}
        {run.linkedTicketKey && <TicketCard ticketKey={run.linkedTicketKey} />}
        <DeniedTools run={run} readOnly={readOnly !== null} />
        {run.error && <div className="rounded-md border border-crit/40 bg-crit/8 px-3 py-2 font-mono text-xs text-[#b3302e]">{run.error}</div>}
        <div ref={bottom} />
      </div>

      <footer className="bg-paper px-5 pt-2 pb-4">
        {run.status === 'waiting_human' && (
          <div className="mb-2 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-[#9a6a06]">
            This run is waiting for you. Reply below to unblock it.
          </div>
        )}
        {readOnly && <div className="mb-2 rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink-soft">{readOnly}</div>}
        {error && <div className="mb-2 text-xs text-crit">{error}</div>}
        <Composer
          value={draft}
          onChange={setDraft}
          onSend={() => void submit()}
          canSend={!readOnly && !!draft.trim()}
          blockedReason={readOnly ? 'Read-only: started with another AI provider' : 'Write a message first'}
          placeholder={run.status === 'running' ? 'Write to steer the running session…' : 'Continue the conversation. The session will be resumed.'}
          minRows={1}
          {...(run.status === 'running' ? { onStop: () => void window.lite.runs.interrupt(run.id) } : {})}
          right={<SessionModelBadge model={run.model} effort={run.effort} />}
        />
      </footer>
    </div>
  )
}

function DeleteRunButton({ runId, onError }: { runId: string; onError: (message: string) => void }) {
  const [confirming, setConfirming] = useState(false)
  useEffect(() => setConfirming(false), [runId])
  const remove = async () => {
    try {
      await window.lite.runs.remove(runId)
    } catch (e) {
      onError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
      setConfirming(false)
    }
  }
  if (!confirming)
    return (
      <button onClick={() => setConfirming(true)} className="rounded-md p-1 text-muted hover:bg-surface hover:text-crit" title="Delete this run">
        <Trash2 className="size-4" />
      </button>
    )
  return (
    <span className="inline-flex items-center gap-1">
      <span className="text-ink-soft">Delete?</span>
      <button onClick={() => void remove()} className="rounded-md bg-crit px-2 py-1 font-medium text-white hover:opacity-90">
        Delete
      </button>
      <button onClick={() => setConfirming(false)} className="rounded-md border border-line px-2 py-1 text-ink-soft hover:bg-surface">
        Cancel
      </button>
    </span>
  )
}

function RowView({ row }: { row: Row }) {
  switch (row.kind) {
    case 'assistant_text':
      return <div className="whitespace-pre-wrap leading-relaxed text-ink">{row.text}</div>
    case 'user_text':
      return <div className="ml-auto w-fit max-w-[80%] whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-ink">{row.text}</div>
    case 'tool_use': {
      if (row.name === REQUEST_HUMAN_TOOL) return <HumanRequestRow pair={row} />
      // pipeline_create and pipeline_update get a review card with the test and the Activate button (story 004).
      const pipelineId = reviewedPipelineId(row.name, row.result)
      return pipelineId ? (
        <div className="space-y-2">
          <ToolRow pair={row} />
          <PipelineReviewCard pipelineId={pipelineId} />
        </div>
      ) : (
        <ToolRow pair={row} />
      )
    }
    case 'result':
      return (
        <div className={`text-xs ${row.ok ? 'text-muted' : 'text-[#9a6a06]'}`}>
          {row.ok ? 'Turn completed' : 'Turn ended with an error'}
          {row.numTurns !== undefined && ` · ${plural(row.numTurns, 'turn')}`}
          {row.costUsd !== undefined && ` · US$ ${row.costUsd.toFixed(4)}`}
        </div>
      )
  }
}

function ToolRow({ pair }: { pair: ToolPair }) {
  const [open, setOpen] = useState(false)
  const pending = !pair.result
  return (
    <div className={`rounded-md border ${pair.result?.isError ? 'border-crit/40' : 'border-line'} bg-card text-xs shadow-card`}>
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink-soft">
        <ChevronRight className={`size-3.5 transition ${open ? 'rotate-90' : ''}`} />
        <Wrench className="size-3.5 text-muted" />
        <span className="font-mono">{pair.name}</span>
        {pair.subagent && <span className="text-muted">subagent</span>}
        {pending && <span className="ml-auto animate-pulse text-accent">running</span>}
        {pair.result?.isError && <span className="ml-auto text-crit">error</span>}
      </button>
      {open && (
        <div className="space-y-2 border-t border-line px-3 py-2">
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-muted">{JSON.stringify(pair.input, null, 2)}</pre>
          {pair.result && <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-ink-soft">{pair.result.text || '(no text)'}</pre>}
        </div>
      )}
    </div>
  )
}

function HumanRequestRow({ pair }: { pair: ToolPair }) {
  const input = (pair.input ?? {}) as { question?: string; context?: string }
  return (
    <div className="rounded-md border border-accent-line bg-accent-soft px-4 py-3">
      <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-accent-700">
        <HandHelping className="size-4" /> Claude asked for your input
      </div>
      <div className="whitespace-pre-wrap text-ink">{input.question}</div>
      {input.context && <div className="mt-2 whitespace-pre-wrap text-sm text-muted">{input.context}</div>}
    </div>
  )
}
