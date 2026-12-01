import { describe, expect, it } from 'vitest'
import { chatItemsFromEvent } from '@shared/chat'

describe('chatItemsFromEvent', () => {
  it('turns assistant text and tool calls into chat items, skipping thinking', () => {
    const e = {
      type: 'assistant', parent_tool_use_id: null,
      message: { content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: 'Vou olhar os logs.' },
        { type: 'tool_use', id: 't1', name: 'mcp__datadog__search_datadog_logs', input: { query: 'status:error' } }
      ] }
    }
    expect(chatItemsFromEvent(e)).toEqual([
      { kind: 'assistant_text', text: 'Vou olhar os logs.' },
      { kind: 'tool_use', id: 't1', name: 'mcp__datadog__search_datadog_logs', input: { query: 'status:error' }, subagent: false }
    ])
  })

  it('turns tool results into chat items and flattens text content', () => {
    const e = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'denied' }] }] } }
    expect(chatItemsFromEvent(e)).toEqual([{ kind: 'tool_result', toolUseId: 't1', text: 'denied', isError: true }])
  })

  it('shows user text messages', () => {
    const e = { type: 'user', message: { content: [{ type: 'text', text: 'tente o banco AAA' }] } }
    expect(chatItemsFromEvent(e)).toEqual([{ kind: 'user_text', text: 'tente o banco AAA' }])
  })

  it('accepts string content for user messages', () => {
    expect(chatItemsFromEvent({ type: 'user', message: { content: 'oi' } })).toEqual([{ kind: 'user_text', text: 'oi' }])
  })

  it('summarizes results', () => {
    const e = { type: 'result', subtype: 'success', is_error: false, result: 'feito', total_cost_usd: 0.01, num_turns: 3 }
    expect(chatItemsFromEvent(e)).toEqual([{ kind: 'result', ok: true, text: 'feito', costUsd: 0.01, numTurns: 3 }])
  })

  it('marks subagent tool calls', () => {
    const e = { type: 'assistant', parent_tool_use_id: 'p1', message: { content: [{ type: 'tool_use', id: 't2', name: 'Read', input: {} }] } }
    expect(chatItemsFromEvent(e)).toEqual([{ kind: 'tool_use', id: 't2', name: 'Read', input: {}, subagent: true }])
  })

  it('hides system and unknown events', () => {
    expect(chatItemsFromEvent({ type: 'system', subtype: 'hook_started' })).toEqual([])
    expect(chatItemsFromEvent({ type: 'rate_limit_event' })).toEqual([])
  })
})
