import { describe, expect, it } from 'vitest'
import type { LogEvent, SignatureSummary } from '@shared/signals'
import type { Verdict } from '@shared/verdict'
import { cardChatName, cardChatPrompt } from '../src/main/signatures/chat-prompt'

const signature: SignatureSummary = {
  id: 'sig-1',
  kind: 'log',
  fingerprint: 'fp',
  service: 'orders-api',
  env: 'prod',
  errorKind: 'PaymentDeclinedException',
  normalizedMessage: 'Payment capture was declined for order <n>',
  occurrences: 12,
  createdAt: '2026-12-09T13:00:00.000Z',
  firstSeen: '2026-12-09T12:58:00.000Z',
  lastSeen: '2026-12-09T14:00:00.000Z',
  baseline: false,
  status: 'triaged',
  firstPipelineId: 'p-1',
  jiraKey: 'SBX-7',
  recentHits: [],
  verdict: null,
  latestRunId: null
}

const verdict: Verdict = {
  verdict: 'bug',
  duplicateOfSignatureId: null,
  severity: 'high',
  title: 'Checkout fails because the gateway declines the capture',
  summary: 'The capture call is declined.',
  rootCauseHypothesis: 'Stale amount after a partial refund.',
  confidence: 0.7,
  evidence: [{ kind: 'log', description: 'capture declined for order 42', link: 'https://example.test/logs/1' }],
  suggestedFix: 'Reload the amount before the capture.',
  ticketBodyMarkdown: '',
  ticket: { action: 'none', key: null }
}

const sample: LogEvent = {
  id: 'e1',
  ts: '2026-12-09T13:59:00.000Z',
  service: 'orders-api',
  env: 'prod',
  status: 'error',
  errorKind: 'PaymentDeclinedException',
  errorMessage: 'Payment capture was declined for order 42',
  logger: 'com.example.PaymentService',
  traceId: 'abc123',
  stack: ['at com.example.PaymentService.capture(PaymentService.java:10)']
}

describe('cardChatPrompt', () => {
  it('hands the card facts to the chat and asks for a guided, step-by-step investigation', () => {
    const prompt = cardChatPrompt({ signature, samples: [sample], pipelineName: 'orders-errors' })
    expect(prompt).toContain('step by step')
    expect(prompt).toContain('- Service: orders-api')
    expect(prompt).toContain('- Environment: prod')
    expect(prompt).toContain('- Message: Payment capture was declined for order <n>')
    expect(prompt).toContain('- Pipeline: orders-errors')
    expect(prompt).toContain('- Linked ticket: SBX-7')
    expect(prompt).toContain('- Card id: sig-1')
    expect(prompt).toContain('2026-12-09T13:00:00.000Z')
    expect(prompt).toContain('com.example.PaymentService')
    expect(prompt).toContain('at com.example.PaymentService.capture(PaymentService.java:10)')
    expect(prompt).toContain('wait for me')
    expect(prompt).not.toContain('## Last investigation')
  })

  it('includes the result of the last investigation when the card has one', () => {
    const prompt = cardChatPrompt({ signature: { ...signature, verdict }, samples: [], pipelineName: null })
    expect(prompt).toContain('- Title: Checkout fails because the gateway declines the capture')
    expect(prompt).toContain('## Last investigation')
    expect(prompt).toContain('Stale amount after a partial refund.')
    expect(prompt).toContain('Reload the amount before the capture.')
    expect(prompt).toContain('capture declined for order 42 (https://example.test/logs/1)')
    expect(prompt).not.toContain('- Pipeline:')
    expect(prompt).not.toContain('## Sample events')
  })

  it('keeps long samples short', () => {
    const long: LogEvent = { ...sample, errorMessage: 'x'.repeat(5000), stack: Array.from({ length: 40 }, (_, i) => `at frame${i}`) }
    const prompt = cardChatPrompt({ signature, samples: [long, long, long, long, long], pipelineName: null })
    expect(prompt.length).toBeLessThan(12_000)
    expect(prompt).not.toContain('at frame39')
  })
})

describe('cardChatName', () => {
  it('names the chat after the verdict title, or the message, cut to fit the sidebar', () => {
    expect(cardChatName({ ...signature, verdict })).toBe('chat · Checkout fails because the gateway declines the capture')
    const long = { ...verdict, title: 'Checkout in the old flow fails because the payment gateway declines every capture' }
    expect(cardChatName({ ...signature, verdict: long })).toBe('chat · Checkout in the old flow fails because the payment gateway …')
    expect(cardChatName(signature)).toBe('chat · Payment capture was declined for order <n>')
  })
})
