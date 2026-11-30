import { createHash } from 'node:crypto'
import type { NewRelicEventType, NewRelicFieldKey } from '@shared/log-sources'
import type { LogEvent } from '@shared/signals'
import { stackFrames } from '../datadog/map'

type Row = Record<string, unknown>

/**
 * Attributes read for each LogEvent field, first match wins (spec 002, D4).
 * A proposal until checked against a real account: agents and forwarders name attributes differently,
 * which is what `source.fields` is for.
 */
const DEFAULTS: Record<NewRelicEventType, Record<Exclude<NewRelicFieldKey, 'id'>, string[]>> = {
  Log: {
    service: ['service.name', 'entity.name', 'service'],
    env: ['environment', 'env', 'deployment.environment'],
    status: ['level', 'log.level', 'status'],
    error_kind: ['error.class', 'error.kind', 'exception.type'],
    error_message: ['error.message', 'exception.message', 'message'],
    logger: ['logger.name', 'logger', 'logger_name'],
    trace_id: ['trace.id', 'traceId', 'trace_id'],
    stack: ['error.stack', 'exception.stacktrace', 'stack_trace']
  },
  TransactionError: {
    service: ['appName', 'entity.name'],
    env: ['environment', 'env'],
    status: ['error.expected'],
    error_kind: ['error.class'],
    error_message: ['error.message'],
    logger: [],
    trace_id: ['trace.id', 'traceId'],
    stack: ['error.stack']
  }
}

const present = (v: unknown) => v !== undefined && v !== null && v !== ''

function pick(row: Row, key: Exclude<NewRelicFieldKey, 'id'>, eventType: NewRelicEventType, fields: Partial<Record<NewRelicFieldKey, string>>): unknown {
  const names = fields[key] ? [fields[key]] : DEFAULTS[eventType][key]
  for (const name of names) if (present(row[name])) return row[name]
  return undefined
}

const str = (v: unknown): string | null => (present(v) ? String(v) : null)

/** One NRQL `SELECT *` row in the shape the dedup needs. */
export function mapNewRelicRow(row: Row, eventType: NewRelicEventType, fields: Partial<Record<NewRelicFieldKey, string>> = {}): LogEvent {
  const ts = new Date(Number(row.timestamp)).toISOString()
  const errorMessage = String(pick(row, 'error_message', eventType, fields) ?? '').slice(0, 2000)
  const traceId = str(pick(row, 'trace_id', eventType, fields))
  const errorKind = str(pick(row, 'error_kind', eventType, fields))
  const ownId = fields.id ? row[fields.id] : eventType === 'Log' ? row.messageId : undefined
  // Rows without an id of their own get one from what identifies them, so the overlap window can skip repeats.
  const id = present(ownId) ? String(ownId) : `nr-${createHash('sha256').update(JSON.stringify([ts, errorKind, errorMessage, traceId])).digest('hex').slice(0, 16)}`
  return {
    id,
    ts,
    service: str(pick(row, 'service', eventType, fields)),
    env: str(pick(row, 'env', eventType, fields)),
    status: eventType === 'TransactionError' && !fields.status ? 'error' : str(pick(row, 'status', eventType, fields)),
    errorKind,
    errorMessage,
    logger: str(pick(row, 'logger', eventType, fields)),
    traceId,
    stack: stackFrames(pick(row, 'stack', eventType, fields))
  }
}
