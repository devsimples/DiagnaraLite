import { describe, expect, it } from 'vitest'
import type { SignatureSummary } from '@shared/signals'
import { applyBoardView, boardFilterOptions, DEFAULT_BOARD_VIEW, type BoardView } from '../src/renderer/src/components/board-view'

function sig(id: string, over: Partial<SignatureSummary> = {}): SignatureSummary {
  return {
    id,
    kind: 'log',
    fingerprint: id,
    service: 'orders-api',
    env: 'prod',
    errorKind: null,
    normalizedMessage: `message ${id}`,
    occurrences: 1,
    createdAt: '2026-11-20T10:00:00Z',
    firstSeen: '2026-11-20T10:00:00Z',
    lastSeen: '2026-11-20T10:00:00Z',
    baseline: false,
    status: 'new',
    firstPipelineId: 'p1',
    jiraKey: null,
    recentHits: [],
    verdict: null,
    latestRunId: null,
    ...over
  }
}

const view = (over: Partial<BoardView>): BoardView => ({ ...DEFAULT_BOARD_VIEW, ...over })
const ids = (list: SignatureSummary[]) => list.map((s) => s.id)

describe('applyBoardView sorting', () => {
  const list = [
    sig('a', { lastSeen: '2026-11-20T10:00:00Z', firstSeen: '2026-11-19T08:00:00Z', occurrences: 50 }),
    sig('b', { lastSeen: '2026-11-20T12:00:00Z', firstSeen: '2026-11-20T09:00:00Z', occurrences: 3 }),
    sig('c', { lastSeen: '2026-11-20T11:00:00Z', firstSeen: '2026-11-18T07:00:00Z', occurrences: 900 })
  ]

  it('sorts by last seen, newest first, by default', () => {
    expect(ids(applyBoardView(list, DEFAULT_BOARD_VIEW))).toEqual(['b', 'c', 'a'])
  })

  it('sorts by number of occurrences', () => {
    expect(ids(applyBoardView(list, view({ sort: 'occurrences', direction: 'desc' })))).toEqual(['c', 'a', 'b'])
  })

  it('sorts by first seen', () => {
    expect(ids(applyBoardView(list, view({ sort: 'firstSeen', direction: 'desc' })))).toEqual(['b', 'a', 'c'])
  })

  it('sorts ascending when asked', () => {
    expect(ids(applyBoardView(list, view({ sort: 'occurrences', direction: 'asc' })))).toEqual(['b', 'a', 'c'])
  })

  it('breaks ties by last seen, newest first, whatever the direction', () => {
    const tied = [sig('old', { occurrences: 5, lastSeen: '2026-11-20T08:00:00Z' }), sig('recent', { occurrences: 5, lastSeen: '2026-11-20T09:00:00Z' })]
    expect(ids(applyBoardView(tied, view({ sort: 'occurrences', direction: 'asc' })))).toEqual(['recent', 'old'])
  })
})

describe('applyBoardView filters', () => {
  const list = [
    sig('server-prod', { service: 'orders-api', env: 'prod', firstPipelineId: 'p1' }),
    sig('server-stage', { service: 'orders-api', env: 'stage', firstPipelineId: 'p2' }),
    sig('inventory-prod', { service: 'inventory-api', env: 'prod', firstPipelineId: 'p3' }),
    sig('orphan', { service: null, env: null, firstPipelineId: null })
  ]
  const filtered = (over: Partial<BoardView>) => ids(applyBoardView(list, view(over))).sort()

  it('filters by environment', () => {
    expect(filtered({ env: 'prod' })).toEqual(['inventory-prod', 'server-prod'])
  })

  it('filters by application, combined with the other filters', () => {
    expect(filtered({ service: 'orders-api' })).toEqual(['server-prod', 'server-stage'])
    expect(filtered({ service: 'orders-api', env: 'prod' })).toEqual(['server-prod'])
  })

  it('filters by the pipeline that caught the error', () => {
    expect(filtered({ pipelineId: 'p2' })).toEqual(['server-stage'])
  })

  it('matches signatures without a value when the filter is null', () => {
    expect(filtered({ env: null })).toEqual(['orphan'])
  })
})

describe('boardFilterOptions', () => {
  it('lists each application and environment once, sorted, with missing values last', () => {
    const options = boardFilterOptions(
      [
        sig('1', { service: 'orders-api', env: 'stage' }),
        sig('2', { service: 'inventory-api', env: 'prod' }),
        sig('3', { service: 'orders-api', env: null }),
        sig('4', { service: null, env: 'prod' })
      ],
      []
    )
    expect(options.services).toEqual(['inventory-api', 'orders-api', null])
    expect(options.envs).toEqual(['prod', 'stage', null])
  })

  it('lists the pipelines that caught errors by name, sorted, with deleted pipelines by short id and none last', () => {
    const options = boardFilterOptions(
      [sig('1', { firstPipelineId: 'p2' }), sig('2', { firstPipelineId: 'p1' }), sig('3', { firstPipelineId: 'p2' }), sig('4', { firstPipelineId: null }), sig('5', { firstPipelineId: 'gone-1234567890' })],
      [
        { id: 'p1', name: 'inventory-errors' },
        { id: 'p2', name: 'checkout-errors' },
        { id: 'p9', name: 'unused' }
      ]
    )
    expect(options.pipelines).toEqual([
      { id: 'p2', name: 'checkout-errors' },
      { id: 'gone-1234567890', name: 'gone-123' },
      { id: 'p1', name: 'inventory-errors' },
      { id: null, name: 'No pipeline' }
    ])
  })
})
