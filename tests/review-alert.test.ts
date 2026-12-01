import { describe, expect, it } from 'vitest'
import type { CheckedFinding, ReviewSummary } from '@shared/reviews'
import { reviewAlert } from '../src/main/reviews/alert'

const base: ReviewSummary = {
  id: 'r1',
  pipelineId: 'p1',
  pipelineName: 'checkout-weekly',
  runId: 'run-1',
  status: 'done',
  trigger: 'schedule',
  windowStart: '2026-11-23T08:00:00.000Z',
  windowEnd: '2026-11-30T08:00:00.000Z',
  createdAt: '2026-11-30T08:00:00.000Z',
  finishedAt: '2026-11-30T09:00:00.000Z',
  folder: null,
  error: null,
  precheck: null,
  result: null,
  reportMarkdown: null,
  costUsd: 3
}

const finding = (status: 'proven' | 'suspected') => ({ status }) as CheckedFinding

describe('reviewAlert', () => {
  it('sums up a finished review with its first verdict sentence', () => {
    const r = { ...base, result: { verdict: 'Two holes left. Details follow.', findings: [finding('proven'), finding('suspected')] } as ReviewSummary['result'] }
    expect(reviewAlert(r)).toEqual({ title: 'Review finished: checkout-weekly', body: '2 findings, 1 proven. Two holes left.' })
  })

  it('reports a failed review with its error', () => {
    expect(reviewAlert({ ...base, status: 'failed', error: 'Datadog refused the keys.' })).toEqual({ title: 'Review failed: checkout-weekly', body: 'Datadog refused the keys.' })
  })

  it('stays quiet when the pre-check found nothing to review', () => {
    expect(reviewAlert({ ...base, status: 'skipped_no_changes', runId: null })).toBeUndefined()
  })
})
