import type { PipelineStatus, PipelineSummary } from '@shared/pipelines'

export type ActivityState = 'running' | 'idle' | 'late' | Exclude<PipelineStatus, 'active'>

export interface PipelineActivity {
  state: ActivityState
  label: string
}

/** Grace on top of two intervals before an active log pipeline counts as late: the scheduler checks every 30s. */
const LATE_GRACE_MS = 60_000

/** What a pipeline is doing right now, for the badge on the Pipelines list. `active` alone only means it is switched on. */
export function pipelineActivity(p: PipelineSummary, now: Date): PipelineActivity {
  if (p.running) return { state: 'running', label: p.kind === 'review' ? 'reviewing' : 'polling' }
  if (p.openRuns > 0) return { state: 'running', label: p.openRuns > 1 ? `investigating · ${p.openRuns}` : 'investigating' }
  if (p.status !== 'active') return { state: p.status, label: p.status }
  if (isLate(p, now)) return { state: 'late', label: 'late' }
  return { state: 'idle', label: 'idle' }
}

function isLate(p: PipelineSummary, now: Date): boolean {
  if (p.kind !== 'log' || !p.intervalMs || !p.lastTick) return false
  return now.getTime() - new Date(p.lastTick.startedAt).getTime() > 2 * p.intervalMs + LATE_GRACE_MS
}
