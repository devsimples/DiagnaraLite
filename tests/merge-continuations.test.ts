import { describe, expect, it } from 'vitest'
import type { LogEvent } from '@shared/signals'
import { mergeContinuations } from '../src/main/dedup/continuations'

const ev = (id: string, message: string, traceId: string | null, stack: string[] = []): LogEvent => ({
  id, ts: '2026-11-18T10:00:00Z', service: 's', env: 'prod', status: 'error', errorKind: null, errorMessage: message, logger: 'L', traceId, stack
})

describe('mergeContinuations', () => {
  it('moves the stack of a "Stack trace:" line into the error of the same trace and drops the line', () => {
    const merged = mergeContinuations([
      ev('1', 'Access denied. URL: /api/users', 't1'),
      ev('2', 'Stack trace:', 't1', ['at com.acme.A.b(A.java:1)'])
    ])
    expect(merged).toEqual([{ ...ev('1', 'Access denied. URL: /api/users', 't1'), stack: ['at com.acme.A.b(A.java:1)'] }])
  })

  it('keeps continuation lines that have no error in the same trace', () => {
    const lonely = ev('3', 'Stack trace:', 't9', ['at x(X.java:1)'])
    expect(mergeContinuations([lonely, ev('4', 'other', 't2')])).toEqual([lonely, ev('4', 'other', 't2')])
  })

  it('keeps a stack the error already had', () => {
    const withStack = ev('5', 'Boom', 't3', ['at own(O.java:1)'])
    expect(mergeContinuations([withStack, ev('6', 'Stack trace:', 't3', ['at other(X.java:1)'])])).toEqual([withStack])
  })

  it('leaves events without a trace id alone', () => {
    const a = ev('7', 'Stack trace:', null, ['at y(Y.java:1)'])
    expect(mergeContinuations([ev('8', 'Boom', null), a])).toEqual([ev('8', 'Boom', null), a])
  })
})
