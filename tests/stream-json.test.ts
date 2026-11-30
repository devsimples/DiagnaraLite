import { describe, expect, it } from 'vitest'
import { JsonLineSplitter, classifyEvent, encodeUserMessage } from '../src/main/claude/stream-json'

describe('JsonLineSplitter', () => {
  it('returns complete JSON lines and keeps partial ones for the next chunk', () => {
    const s = new JsonLineSplitter()
    expect(s.push('{"type":"a"}\n{"type":')).toEqual([{ type: 'a' }])
    expect(s.push('"b"}\n\n')).toEqual([{ type: 'b' }])
  })

  it('wraps lines that are not JSON instead of throwing', () => {
    const s = new JsonLineSplitter()
    expect(s.push('not json\n')).toEqual([{ type: 'lite_unparsed', raw: 'not json' }])
  })

  it('flushes a trailing line without newline', () => {
    const s = new JsonLineSplitter()
    s.push('{"type":"x"}')
    expect(s.flush()).toEqual([{ type: 'x' }])
  })
})

describe('classifyEvent', () => {
  it('reads session state changes', () => {
    expect(classifyEvent({ type: 'system', subtype: 'session_state_changed', state: 'idle' })).toEqual({ kind: 'session_state', state: 'idle' })
  })

  it('reads the session title', () => {
    expect(classifyEvent({ type: 'system', subtype: 'session_title_changed', title: 'p · 2026' })).toEqual({ kind: 'title', title: 'p · 2026' })
  })

  it('reads init metadata', () => {
    const e = { type: 'system', subtype: 'init', model: 'claude-haiku-5-5', cwd: '/tmp', claude_code_version: '2.1.327', mcp_servers: [{ name: 'datadog', status: 'connected' }] }
    expect(classifyEvent(e)).toEqual({ kind: 'init', model: 'claude-haiku-5-5', cwd: '/tmp', version: '2.1.327', mcpServers: [{ name: 'datadog', status: 'connected' }] })
  })

  it('reads a successful result with structured output, cost and denials', () => {
    const e = {
      type: 'result', subtype: 'success', is_error: false, result: 'ok', structured_output: { verdict: 'bug' },
      total_cost_usd: 0.0074, num_turns: 2, permission_denials: [{ tool_name: 'Bash' }], session_id: 's'
    }
    expect(classifyEvent(e)).toEqual({
      kind: 'result', ok: true, subtype: 'success', text: 'ok', structuredOutput: { verdict: 'bug' },
      costUsd: 0.0074, numTurns: 2, permissionDenials: [{ tool_name: 'Bash' }]
    })
  })

  it('treats error results as not ok', () => {
    const r = classifyEvent({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 40 })
    expect(r).toMatchObject({ kind: 'result', ok: false, subtype: 'error_max_turns', numTurns: 40, permissionDenials: [] })
  })

  it('reads rate limit status and utilization', () => {
    const e = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.3 } } } }
    expect(classifyEvent(e)).toEqual({ kind: 'rate_limit', status: 'allowed', window: 'five_hour', utilization: 0.3 })
  })

  it('reads api retries', () => {
    expect(classifyEvent({ type: 'system', subtype: 'api_retry', attempt: 2, error: 'rate_limit' })).toEqual({ kind: 'api_retry', attempt: 2, error: 'rate_limit' })
  })

  it('returns other for anything it does not know', () => {
    expect(classifyEvent({ type: 'system', subtype: 'hook_started' })).toEqual({ kind: 'other' })
    expect(classifyEvent({ type: 'something_new' })).toEqual({ kind: 'other' })
  })
})

describe('encodeUserMessage', () => {
  it('encodes a user text message as one stream-json line', () => {
    const line = encodeUserMessage('olá')
    expect(line.endsWith('\n')).toBe(true)
    expect(JSON.parse(line)).toEqual({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'olá' }] } })
  })
})
