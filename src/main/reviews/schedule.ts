import { parseCron } from './cron'

const DAY = 86_400_000

/**
 * The scheduled time a review is due for, or undefined. Due when the latest scheduled time at or before `now`
 * came after `anchor` (the last review, or the activation). Missed times collapse into one run (ADR 0011).
 */
export function dueAt(schedule: string, now: Date, anchor: Date): Date | undefined {
  const last = parseCron(schedule).previous(now)
  return last && last.getTime() > anchor.getTime() ? last : undefined
}

export function nextRunAt(schedule: string, now: Date): Date | undefined {
  return parseCron(schedule).next(now)
}

const days = (ms: number) => {
  const d = ms / DAY
  return `${Number.isInteger(d) ? d : d.toFixed(1)} day${d === 1 ? '' : 's'}`
}

/** From the end of the last finished review to now, at most `maxMs`. The first review looks back `initialMs`. */
export function reviewWindow(opts: { now: Date; lastEnd: Date | null; initialMs: number; maxMs: number }): { from: Date; to: Date; reason: string } {
  const { now, lastEnd } = opts
  if (!lastEnd) return { from: new Date(now.getTime() - opts.initialMs), to: now, reason: `first review, ${days(opts.initialMs)}` }
  const floor = now.getTime() - opts.maxMs
  if (lastEnd.getTime() < floor) return { from: new Date(floor), to: now, reason: `since the last review, capped at ${days(opts.maxMs)}` }
  return { from: lastEnd, to: now, reason: 'since the last review' }
}
