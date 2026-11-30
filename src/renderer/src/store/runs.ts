import { create } from 'zustand'
import type { RunEventRecord, RunSummary } from '@shared/runs'

interface RunsState {
  runs: Record<string, RunSummary>
  events: Record<string, RunEventRecord[]>
  selectedId: string | null
  select(id: string | null): void
  loadRuns(): Promise<void>
  loadEvents(id: string): Promise<void>
  upsertRun(run: RunSummary): void
  removeRun(id: string): void
  appendEvent(event: { runId: string; seq: number; payload: unknown }): void
}

export const useRuns = create<RunsState>((set, get) => ({
  runs: {},
  events: {},
  selectedId: null,
  select: (id) => {
    set({ selectedId: id })
    if (id) void get().loadEvents(id)
  },
  loadRuns: async () => {
    const list = await window.lite.runs.list()
    set({ runs: Object.fromEntries(list.map((r) => [r.id, r])) })
  },
  loadEvents: async (id) => {
    const known = get().events[id] ?? []
    const after = known.at(-1)?.seq ?? 0
    const fresh = await window.lite.runs.events(id, after)
    set((s) => ({ events: { ...s.events, [id]: merge(s.events[id] ?? [], fresh) } }))
  },
  upsertRun: (run) => set((s) => ({ runs: { ...s.runs, [run.id]: run } })),
  removeRun: (id) =>
    set((s) => {
      const { [id]: _run, ...runs } = s.runs
      const { [id]: _events, ...events } = s.events
      return { runs, events, selectedId: s.selectedId === id ? null : s.selectedId }
    }),
  appendEvent: ({ runId, seq, payload }) =>
    set((s) => {
      const list = s.events[runId]
      if (!list) return s
      const type = typeof payload === 'object' && payload !== null && 'type' in payload ? String((payload as { type: unknown }).type) : 'unknown'
      return { events: { ...s.events, [runId]: merge(list, [{ runId, seq, type, payload, createdAt: new Date().toISOString() }]) } }
    })
}))

function merge(current: RunEventRecord[], incoming: RunEventRecord[]): RunEventRecord[] {
  if (incoming.length === 0) return current
  const bySeq = new Map(current.map((e) => [e.seq, e]))
  for (const e of incoming) bySeq.set(e.seq, e)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

export function subscribeRuns(): () => void {
  const offUpdated = window.lite.runs.onUpdated((run) => useRuns.getState().upsertRun(run))
  const offEvent = window.lite.runs.onEvent((event) => useRuns.getState().appendEvent(event))
  const offFocus = window.lite.runs.onFocus((runId) => useRuns.getState().select(runId))
  const offDeleted = window.lite.runs.onDeleted((runId) => useRuns.getState().removeRun(runId))
  return () => {
    offDeleted()
    offUpdated()
    offEvent()
    offFocus()
  }
}
