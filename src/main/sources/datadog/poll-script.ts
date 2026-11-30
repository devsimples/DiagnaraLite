import type { LogEvent } from '@shared/signals'

export interface PollParams {
  query: string
  /** ISO timestamps. */
  from: string
  to: string
  pageLimit: number
  maxPages: number
}

/**
 * Fixed script sent to the Datadog MCP `execute_code` tool (ADR 0003). It runs in Datadog's sandbox,
 * lists matching logs oldest first across a few pages and returns only the fields the dedup needs.
 */
export function buildPollScript(params: PollParams): string {
  return `import { client, v2 } from "@datadog/datadog-api-client";
const P = ${JSON.stringify(params)};
const logs = new v2.LogsApi(client.createConfiguration());
const frames = (text) => String(text ?? "").split("\\n").map((l) => l.trim()).filter((l) => l.startsWith("at ")).slice(0, 8);
const events = [];
const warnings = [];
let cursor;
let pages = 0;
do {
  const page = { limit: P.pageLimit };
  if (cursor) page.cursor = cursor;
  const res = await logs.listLogs({ body: { filter: { query: P.query, from: P.from, to: P.to }, page, sort: "timestamp" } });
  for (const w of res.meta?.warnings ?? []) warnings.push(w.title ?? w.code ?? "warning");
  for (const item of res.data ?? []) {
    const a = item.attributes ?? {};
    const at = a.attributes ?? {};
    const err = at.error ?? {};
    const tags = a.tags ?? [];
    events.push({
      id: item.id,
      ts: a.timestamp,
      service: a.service ?? null,
      env: tags.find((t) => t.startsWith("env:"))?.slice(4) ?? null,
      status: a.status ?? null,
      errorKind: err.kind ?? null,
      errorMessage: String(err.message ?? a.message ?? "").slice(0, 2000),
      logger: at.logger_name ?? at.logger?.name ?? null,
      traceId: at.dd?.trace_id ?? null,
      stack: frames(err.stack ?? at.stack_trace)
    });
  }
  cursor = res.meta?.page?.after;
  pages++;
} while (cursor && pages < P.maxPages);
return { events, truncated: Boolean(cursor), warnings };`
}

export interface PollResult {
  events: LogEvent[]
  /** True when more matching logs existed than the page budget allowed. */
  truncated: boolean
  warnings: string[]
}

interface ToolResultLike {
  isError?: unknown
  content?: unknown
  structuredContent?: unknown
}

type Envelope = { outcome?: string; success?: boolean; value?: unknown; error?: unknown }

function envelopeFrom(result: ToolResultLike): Envelope | undefined {
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent as Envelope
  const first = Array.isArray(result.content) ? (result.content[0] as { type?: string; text?: string } | undefined) : undefined
  if (first?.type !== 'text' || typeof first.text !== 'string') return undefined
  try {
    return JSON.parse(first.text) as Envelope
  } catch {
    return undefined
  }
}

function describeError(error: unknown): string {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message)
  return JSON.stringify(error)
}

/** Reads the `execute_code` tool result returned by the Datadog MCP server. */
export function parsePollResult(raw: object): PollResult {
  const result = raw as ToolResultLike
  const envelope = envelopeFrom(result)
  if (!envelope) {
    const text = Array.isArray(result.content) ? JSON.stringify(result.content).slice(0, 300) : String(result.content)
    throw new Error(`unexpected execute_code result: ${text}`)
  }
  if (result.isError === true || envelope.success === false || envelope.outcome === 'error') {
    throw new Error(`Datadog execute_code failed: ${describeError(envelope.error ?? envelope)}`)
  }
  const value = envelope.value as Partial<PollResult> | undefined
  if (!value || !Array.isArray(value.events)) throw new Error('unexpected execute_code result: no events array')
  return { events: value.events, truncated: value.truncated === true, warnings: Array.isArray(value.warnings) ? value.warnings : [] }
}
