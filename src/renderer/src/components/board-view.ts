import type { SignatureSummary } from '@shared/signals'

export type BoardSort = 'lastSeen' | 'firstSeen' | 'occurrences'

/** Filter value that matches every signature. `null` matches signatures without a value. */
export const ALL = '*'
export type BoardFilter = typeof ALL | string | null

export interface BoardView {
  sort: BoardSort
  direction: 'asc' | 'desc'
  service: BoardFilter
  env: BoardFilter
  pipelineId: BoardFilter
}

export const DEFAULT_BOARD_VIEW: BoardView = { sort: 'lastSeen', direction: 'desc', service: ALL, env: ALL, pipelineId: ALL }

const KEY: Record<BoardSort, (s: SignatureSummary) => number> = {
  lastSeen: (s) => Date.parse(s.lastSeen),
  firstSeen: (s) => Date.parse(s.firstSeen),
  occurrences: (s) => s.occurrences
}

const matches = (filter: BoardFilter, value: string | null) => filter === ALL || filter === value

export function applyBoardView(list: readonly SignatureSummary[], view: BoardView): SignatureSummary[] {
  const key = KEY[view.sort]
  const sign = view.direction === 'asc' ? 1 : -1
  return list
    .filter((s) => matches(view.service, s.service) && matches(view.env, s.env) && matches(view.pipelineId, s.firstPipelineId))
    .sort((a, b) => sign * (key(a) - key(b)) || KEY.lastSeen(b) - KEY.lastSeen(a))
}

/** Distinct values, sorted, with `null` (no value) last. */
function distinct(values: (string | null)[]): (string | null)[] {
  const unique = [...new Set(values)]
  const named = unique.filter((v): v is string => v !== null).sort((a, b) => a.localeCompare(b))
  return unique.includes(null) ? [...named, null] : named
}

export interface BoardFilterOptions {
  services: (string | null)[]
  envs: (string | null)[]
  pipelines: { id: string | null; name: string }[]
}

export function boardFilterOptions(list: readonly SignatureSummary[], pipelines: readonly { id: string; name: string }[]): BoardFilterOptions {
  const names = new Map(pipelines.map((p) => [p.id, p.name]))
  const pipelineIds = distinct(list.map((s) => s.firstPipelineId))
  const named = pipelineIds
    .filter((id): id is string => id !== null)
    .map((id) => ({ id: id as string | null, name: names.get(id) ?? id.slice(0, 8) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    services: distinct(list.map((s) => s.service)),
    envs: distinct(list.map((s) => s.env)),
    pipelines: pipelineIds.includes(null) ? [...named, { id: null, name: 'No pipeline' }] : named
  }
}
