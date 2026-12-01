import type { LogEvent } from '@shared/signals'

/** Log lines that only carry the rest of a previous error, like "Stack trace:" written as its own log entry. */
const CONTINUATION = /^\s*(stack\s*trace|stacktrace|caused by|exception details)\s*:?\s*$/i

/**
 * Some apps log the error and its stack trace as two entries with the same trace id. Folds the continuation
 * into the error so it does not become a signature of its own. Events without a trace id are left alone.
 */
export function mergeContinuations(events: LogEvent[]): LogEvent[] {
  const errorByTrace = new Map<string, LogEvent>()
  for (const e of events) {
    if (e.traceId && !CONTINUATION.test(e.errorMessage) && !errorByTrace.has(e.traceId)) errorByTrace.set(e.traceId, e)
  }

  const out: LogEvent[] = []
  const replaced = new Map<string, LogEvent>()
  for (const e of events) {
    const owner = e.traceId && CONTINUATION.test(e.errorMessage) ? errorByTrace.get(e.traceId) : undefined
    if (!owner) {
      out.push(e)
      continue
    }
    const current = replaced.get(owner.id) ?? owner
    if (current.stack.length === 0 && e.stack.length > 0) {
      const merged = { ...current, stack: e.stack }
      replaced.set(owner.id, merged)
    }
  }
  return out.map((e) => replaced.get(e.id) ?? e)
}
