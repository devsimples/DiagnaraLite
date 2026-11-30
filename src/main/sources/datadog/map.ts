import type { LogEvent } from '@shared/signals'

/** Stack lines that look like frames, as the execute_code script keeps them. */
export const stackFrames = (text: unknown): string[] =>
  String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('at '))
    .slice(0, 8)

interface RawLog {
  id?: unknown
  attributes?: {
    timestamp?: unknown
    service?: unknown
    status?: unknown
    message?: unknown
    tags?: unknown
    attributes?: Record<string, unknown>
  }
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {})
const str = (v: unknown): string | null => (v === undefined || v === null ? null : String(v))

/**
 * One Datadog log, as POST /api/v2/logs/events/search returns it, in the shape the dedup needs.
 * Keep it in step with the copy inside `poll-script.ts`, which runs in Datadog's sandbox; a test compares both.
 */
export function mapDatadogLog(item: unknown): LogEvent {
  const raw = item as RawLog
  const a = raw.attributes ?? {}
  const at = a.attributes ?? {}
  const err = obj(at.error)
  const tags = Array.isArray(a.tags) ? (a.tags as unknown[]).map(String) : []
  return {
    id: String(raw.id),
    ts: typeof a.timestamp === 'string' ? a.timestamp : new Date(a.timestamp as string | number).toISOString(),
    service: str(a.service),
    env: tags.find((t) => t.startsWith('env:'))?.slice(4) ?? null,
    status: str(a.status),
    errorKind: str(err.kind),
    errorMessage: String(err.message ?? a.message ?? '').slice(0, 2000),
    logger: str(at.logger_name ?? obj(at.logger).name),
    traceId: str(obj(at.dd).trace_id),
    stack: stackFrames(err.stack ?? at.stack_trace)
  }
}
