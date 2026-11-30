/** Splits a byte stream into JSON objects, one per line. Lines that are not JSON are wrapped, never thrown. */
export class JsonLineSplitter {
  private buffer = ''

  push(chunk: string): unknown[] {
    this.buffer += chunk
    const out: unknown[] = []
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      const parsed = parseLine(line)
      if (parsed !== undefined) out.push(parsed)
      newline = this.buffer.indexOf('\n')
    }
    return out
  }

  flush(): unknown[] {
    const rest = this.buffer
    this.buffer = ''
    const parsed = parseLine(rest)
    return parsed === undefined ? [] : [parsed]
  }
}

function parseLine(line: string): unknown {
  const trimmed = line.trim()
  if (!trimmed) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return { type: 'lite_unparsed', raw: trimmed }
  }
}

export type RunSignal =
  | { kind: 'session_state'; state: string }
  | { kind: 'title'; title: string }
  | { kind: 'init'; model: string; cwd: string; version: string; mcpServers: { name: string; status: string }[] }
  | {
      kind: 'result'
      ok: boolean
      subtype: string
      text?: string
      structuredOutput?: unknown
      costUsd?: number
      numTurns?: number
      permissionDenials: unknown[]
    }
  | { kind: 'rate_limit'; status: string; window?: string; utilization?: number }
  | { kind: 'api_retry'; attempt: number; error: string }
  | { kind: 'other' }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined)

/** Reduces a raw stream-json event to the signals the run engine acts on. */
export function classifyEvent(event: unknown): RunSignal {
  if (!isObj(event)) return { kind: 'other' }
  const type = event.type
  const subtype = event.subtype

  if (type === 'system' && subtype === 'session_state_changed') return { kind: 'session_state', state: str(event.state) ?? 'unknown' }
  if (type === 'system' && subtype === 'session_title_changed') return { kind: 'title', title: str(event.title) ?? '' }
  if (type === 'system' && subtype === 'init') {
    const servers = Array.isArray(event.mcp_servers) ? event.mcp_servers.filter(isObj) : []
    return {
      kind: 'init',
      model: str(event.model) ?? '',
      cwd: str(event.cwd) ?? '',
      version: str(event.claude_code_version) ?? '',
      mcpServers: servers.map((s) => ({ name: str(s.name) ?? '', status: str(s.status) ?? '' }))
    }
  }
  if (type === 'system' && subtype === 'api_retry') return { kind: 'api_retry', attempt: num(event.attempt) ?? 0, error: str(event.error) ?? 'unknown' }

  if (type === 'result') {
    const signal: RunSignal = {
      kind: 'result',
      ok: event.is_error !== true && subtype === 'success',
      subtype: str(subtype) ?? 'unknown',
      permissionDenials: Array.isArray(event.permission_denials) ? event.permission_denials : []
    }
    const text = str(event.result)
    if (text !== undefined) signal.text = text
    if (event.structured_output !== undefined && event.structured_output !== null) signal.structuredOutput = event.structured_output
    const cost = num(event.total_cost_usd)
    if (cost !== undefined) signal.costUsd = cost
    const turns = num(event.num_turns)
    if (turns !== undefined) signal.numTurns = turns
    return signal
  }

  if (type === 'rate_limit_event' && isObj(event.rate_limit_info)) {
    const info = event.rate_limit_info
    const window = str(info.rateLimitType)
    const windows = isObj(info.unifiedWindows) ? info.unifiedWindows : {}
    const current = window && isObj(windows[window]) ? (windows[window] as Obj) : undefined
    const signal: RunSignal = { kind: 'rate_limit', status: str(info.status) ?? 'unknown' }
    if (window) signal.window = window
    const utilization = num(current?.utilization)
    if (utilization !== undefined) signal.utilization = utilization
    return signal
  }

  return { kind: 'other' }
}

/** One user message in the stream-json input format. */
export function encodeUserMessage(text: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n'
}
