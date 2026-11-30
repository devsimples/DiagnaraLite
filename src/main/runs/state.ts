import type { RunStatus } from '@shared/runs'

export type RunTransition =
  | 'start'
  | 'human_requested'
  | 'resume'
  | 'finished'
  | 'needs_attention'
  | 'process_failed'
  | 'launch_failed'
  | 'verification_failed'
  | 'cancelled'
  | 'app_restarted'

const RESUMABLE: RunStatus[] = ['completed', 'needs_attention', 'failed', 'cancelled', 'interrupted', 'waiting_human']

/** Run lifecycle from spec section 6.2. Throws on transitions that indicate a bug in the engine. */
export function transition(from: RunStatus, event: RunTransition): RunStatus {
  switch (event) {
    case 'start':
      if (from === 'queued') return 'running'
      break
    case 'human_requested':
      if (from === 'running') return 'waiting_human'
      break
    case 'resume':
      if (RESUMABLE.includes(from)) return 'running'
      break
    case 'finished':
      if (from === 'running') return 'completed'
      break
    case 'needs_attention':
      if (from === 'running') return 'needs_attention'
      break
    case 'process_failed':
      if (from === 'running') return 'failed'
      break
    case 'verification_failed':
      if (from === 'completed') return 'needs_attention'
      break
    case 'launch_failed':
      if (from === 'queued') return 'failed'
      break
    case 'cancelled':
      if (from === 'running' || from === 'queued' || from === 'waiting_human') return 'cancelled'
      break
    case 'app_restarted':
      if (from === 'running') return 'interrupted'
      return from
  }
  throw new Error(`invalid run transition: ${from} + ${event}`)
}

export interface ResultFacts {
  ok: boolean
  subtype: string
  structuredOutput?: unknown
}

export interface ResultContext {
  requiresStructuredOutput: boolean
  /** request_human was called during this turn. */
  waitingHuman: boolean
}

/** Decides the status a run lands on after a `result` event. */
export function statusAfterResult(result: ResultFacts, ctx: ResultContext): RunStatus {
  if (ctx.waitingHuman) return 'waiting_human'
  if (!result.ok) return 'needs_attention'
  if (ctx.requiresStructuredOutput && result.structuredOutput === undefined) return 'needs_attention'
  return 'completed'
}
