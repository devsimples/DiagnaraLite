import { describe, expect, it } from 'vitest'
import { buildPollScript, parsePollResult } from '../src/main/sources/datadog/poll-script'

describe('buildPollScript', () => {
  it('embeds the parameters as JSON so quotes in the query cannot break the script', () => {
    const script = buildPollScript({ query: 'service:"a b" status:error', from: '2026-11-18T00:00:00.000Z', to: '2026-11-18T00:10:00.000Z', pageLimit: 500, maxPages: 4 })
    expect(script).toContain('const P = {"query":"service:\\"a b\\" status:error","from":"2026-11-18T00:00:00.000Z","to":"2026-11-18T00:10:00.000Z","pageLimit":500,"maxPages":4};')
    expect(script).toContain('v2.LogsApi')
  })
})

describe('parsePollResult', () => {
  const ok = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          outcome: 'success',
          success: true,
          value: {
            events: [{ id: 'x', ts: '2026-11-18T00:29:46.797Z', service: 'billing-api', env: 'stage', status: 'error', errorKind: null, errorMessage: 'boom', logger: 'L', traceId: 't', stack: ['at a(A.java:1)'] }],
            truncated: false,
            warnings: []
          }
        })
      }
    ]
  }

  it('reads events from a successful execute_code result', () => {
    const r = parsePollResult(ok)
    expect(r.events).toHaveLength(1)
    expect(r.events[0]).toMatchObject({ id: 'x', service: 'billing-api', errorMessage: 'boom' })
    expect(r.truncated).toBe(false)
  })

  it('throws with the server message when execute_code failed', () => {
    const failed = { isError: true, content: [{ type: 'text', text: JSON.stringify({ outcome: 'error', success: false, error: { message: 'invalid query' } }) }] }
    expect(() => parsePollResult(failed)).toThrow(/invalid query/)
  })

  it('throws on a result that is not the expected JSON', () => {
    expect(() => parsePollResult({ content: [{ type: 'text', text: 'oops' }] })).toThrow(/unexpected/)
  })
})
