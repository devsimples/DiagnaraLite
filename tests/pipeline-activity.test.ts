import { describe, expect, it } from 'vitest'
import type { PipelineSummary } from '@shared/pipelines'
import { pipelineActivity } from '../src/renderer/src/components/pipeline-activity'

const now = new Date('2026-12-14T18:00:00.000Z')
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString()
const tick = (m: number) => ({ id: 't1', startedAt: minutesAgo(m), finishedAt: minutesAgo(m), eventsFetched: 0, newSignatures: 0, error: null })

const pipeline = (over: Partial<PipelineSummary> = {}): PipelineSummary => ({
  id: 'p1',
  kind: 'log',
  name: 'orders-errors',
  status: 'active',
  yaml: '',
  description: null,
  query: 'service:orders status:error',
  connection: 'datadog-us1',
  intervalMs: 5 * 60_000,
  schedule: null,
  lastTick: tick(2),
  nextRunAt: minutesAgo(-3),
  running: false,
  openRuns: 0,
  updatedAt: minutesAgo(60),
  ...over
})

describe('pipelineActivity', () => {
  it('says a log pipeline is polling while its poll is in flight', () => {
    expect(pipelineActivity(pipeline({ running: true }), now)).toEqual({ state: 'running', label: 'polling' })
  })

  it('says a review pipeline is reviewing while a review is open', () => {
    expect(pipelineActivity(pipeline({ kind: 'review', running: true, intervalMs: null, lastTick: null }), now)).toEqual({ state: 'running', label: 'reviewing' })
  })

  it('says a pipeline is investigating while it has open investigations, with the count when there are several', () => {
    expect(pipelineActivity(pipeline({ openRuns: 1 }), now)).toEqual({ state: 'running', label: 'investigating' })
    expect(pipelineActivity(pipeline({ openRuns: 3 }), now)).toEqual({ state: 'running', label: 'investigating · 3' })
    expect(pipelineActivity(pipeline({ status: 'paused', openRuns: 1 }), now)).toEqual({ state: 'running', label: 'investigating' })
  })

  it('says an active pipeline with nothing in flight is idle', () => {
    expect(pipelineActivity(pipeline(), now)).toEqual({ state: 'idle', label: 'idle' })
    expect(pipelineActivity(pipeline({ kind: 'review', intervalMs: null, lastTick: null }), now)).toEqual({ state: 'idle', label: 'idle' })
  })

  it('says an active log pipeline is late when it has not polled for more than two intervals and a minute', () => {
    expect(pipelineActivity(pipeline({ lastTick: tick(12) }), now)).toEqual({ state: 'late', label: 'late' })
    expect(pipelineActivity(pipeline({ lastTick: tick(10) }), now)).toEqual({ state: 'idle', label: 'idle' })
  })

  it('shows the status of a pipeline that is not active and has nothing open', () => {
    expect(pipelineActivity(pipeline({ status: 'draft', lastTick: null }), now)).toEqual({ state: 'draft', label: 'draft' })
    expect(pipelineActivity(pipeline({ status: 'paused' }), now)).toEqual({ state: 'paused', label: 'paused' })
    expect(pipelineActivity(pipeline({ status: 'error' }), now)).toEqual({ state: 'error', label: 'error' })
  })
})
