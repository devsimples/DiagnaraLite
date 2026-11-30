import type { RunStatus } from '@shared/runs'

const LABELS: Record<RunStatus, string> = {
  queued: 'queued',
  running: 'running',
  waiting_human: 'waiting for you',
  completed: 'completed',
  needs_attention: 'needs attention',
  failed: 'failed',
  cancelled: 'cancelled',
  interrupted: 'interrupted'
}

const TONES: Record<RunStatus, string> = {
  queued: 'bg-surface-2 text-muted',
  running: 'bg-accent-soft text-accent-700',
  waiting_human: 'bg-warn/15 text-[#9a6a06]',
  completed: 'bg-ok/12 text-[#0d7a4d]',
  needs_attention: 'bg-warn/15 text-[#9a6a06]',
  failed: 'bg-crit/12 text-[#b3302e]',
  cancelled: 'bg-surface-2 text-muted',
  interrupted: 'bg-surface-2 text-muted'
}

export function StatusBadge({ status, live }: { status: RunStatus; live?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${TONES[status]}`}>
      {status === 'running' && <span className="size-1.5 animate-pulse rounded-full bg-accent-bright" />}
      {LABELS[status]}
      {live && status !== 'running' && <span className="opacity-60">· session open</span>}
    </span>
  )
}
