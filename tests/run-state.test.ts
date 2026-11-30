import { describe, expect, it } from 'vitest'
import { transition, statusAfterResult } from '../src/main/runs/state'

describe('transition', () => {
  it('follows the happy path', () => {
    expect(transition('queued', 'start')).toBe('running')
    expect(transition('running', 'human_requested')).toBe('waiting_human')
    expect(transition('waiting_human', 'resume')).toBe('running')
  })

  it('lets every final state be resumed from the chat', () => {
    for (const s of ['completed', 'needs_attention', 'failed', 'cancelled', 'interrupted'] as const) {
      expect(transition(s, 'resume')).toBe('running')
    }
  })

  it('marks running and waiting runs as interrupted when the app restarts', () => {
    expect(transition('running', 'app_restarted')).toBe('interrupted')
    expect(transition('waiting_human', 'app_restarted')).toBe('waiting_human')
  })

  it('rejects transitions that make no sense', () => {
    expect(() => transition('completed', 'human_requested')).toThrow(/completed.*human_requested/)
    expect(() => transition('queued', 'resume')).toThrow()
  })
})

describe('statusAfterResult', () => {
  it('completes a successful run', () => {
    expect(statusAfterResult({ ok: true, subtype: 'success' }, { requiresStructuredOutput: false, waitingHuman: false })).toBe('completed')
  })

  it('needs attention when the schema output is missing', () => {
    expect(statusAfterResult({ ok: true, subtype: 'success' }, { requiresStructuredOutput: true, waitingHuman: false })).toBe('needs_attention')
    expect(statusAfterResult({ ok: true, subtype: 'success', structuredOutput: {} }, { requiresStructuredOutput: true, waitingHuman: false })).toBe('completed')
  })

  it('needs attention when the run hit a limit or errored inside', () => {
    expect(statusAfterResult({ ok: false, subtype: 'error_max_turns' }, { requiresStructuredOutput: false, waitingHuman: false })).toBe('needs_attention')
    expect(statusAfterResult({ ok: false, subtype: 'error_max_budget_usd' }, { requiresStructuredOutput: false, waitingHuman: false })).toBe('needs_attention')
  })

  it('stays waiting when the turn ended because Claude asked for help', () => {
    expect(statusAfterResult({ ok: true, subtype: 'success' }, { requiresStructuredOutput: true, waitingHuman: true })).toBe('waiting_human')
  })
})
