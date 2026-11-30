import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DashboardStats } from '@shared/dashboard'
import type { LiteDatabase } from '../src/main/db/client'
import { loadDashboardStats } from '../src/main/dashboard/stats'
import { pipelines, runs, signatureHits, signatures, ticks } from '../src/main/db/schema'
import { freshTestDatabase } from './helpers/test-db'

// Days are bucketed in the machine's time zone; pin it so the test does not depend on where it runs.
process.env.TZ = 'America/Sao_Paulo'

const NOW = new Date('2026-11-20T15:30:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const HOUR = 3_600_000
const DAY = 24 * HOUR

let db: LiteDatabase
let stats: DashboardStats
let activeId: string
let waitingRunId: string

async function signature(values: Partial<typeof signatures.$inferInsert> & { fingerprint: string }) {
  const [row] = await db.orm
    .insert(signatures)
    .values({ normalizedMessage: 'boom', firstSeen: ago(HOUR), lastSeen: ago(HOUR), service: 'svc-a', ...values })
    .returning({ id: signatures.id })
  return row!.id
}

beforeAll(async () => {
  db = await freshTestDatabase()
  const [active] = await db.orm.insert(pipelines).values({ name: 'active-one', yaml: 'x', status: 'active' }).returning({ id: pipelines.id })
  await db.orm.insert(pipelines).values({ name: 'draft-one', yaml: 'x', status: 'draft' })
  activeId = active!.id

  await db.orm.insert(ticks).values([
    { pipelineId: activeId, startedAt: ago(2 * HOUR), finishedAt: ago(2 * HOUR), eventsFetched: 10, newSignatures: 2 },
    { pipelineId: activeId, startedAt: ago(HOUR), finishedAt: ago(HOUR), eventsFetched: 5, newSignatures: 1 },
    { pipelineId: activeId, startedAt: ago(10 * 60_000), finishedAt: ago(10 * 60_000), error: 'datadog timeout' },
    // Older than a day: not counted.
    { pipelineId: activeId, startedAt: ago(2 * DAY), finishedAt: ago(2 * DAY), eventsFetched: 99, newSignatures: 9 }
  ])

  const a = await signature({ fingerprint: 'a', status: 'new', firstSeen: ago(HOUR) })
  const b = await signature({ fingerprint: 'b', status: 'ticketed', jiraKey: 'SBX-1', firstSeen: ago(DAY), service: 'svc-b',
    verdict: { verdict: 'bug', severity: 'high' } })
  await signature({ fingerprint: 'c', status: 'not_a_bug', firstSeen: ago(DAY), verdict: { verdict: 'not_a_bug', severity: 'low' } })
  await signature({ fingerprint: 'd', status: 'baseline', baseline: true, firstSeen: ago(HOUR) })
  // First seen 20 days ago: outside the 14-day chart.
  await signature({ fingerprint: 'e', status: 'resolved', firstSeen: ago(20 * DAY) })

  await db.orm.insert(signatureHits).values([
    { signatureId: a, bucket: new Date('2026-11-20T15:01:00Z'), count: 3 },
    { signatureId: a, bucket: new Date('2026-11-20T15:20:00Z'), count: 4 },
    { signatureId: b, bucket: new Date('2026-11-20T14:05:00Z'), count: 2 },
    { signatureId: b, bucket: new Date('2026-11-20T12:59:00Z'), count: 20 },
    // Older than 24h: not counted.
    { signatureId: b, bucket: new Date('2026-11-19T10:00:00Z'), count: 500 }
  ])

  waitingRunId = randomUUID()
  await db.orm.insert(runs).values([
    { id: randomUUID(), name: 'inv done', kind: 'investigation', status: 'completed', cwd: '/', costUsd: 1.5, createdAt: ago(2 * DAY) },
    { id: waitingRunId, name: 'inv waiting', kind: 'investigation', status: 'waiting_human', cwd: '/', costUsd: 0.25, createdAt: ago(HOUR) },
    { id: randomUUID(), name: 'inv old', kind: 'investigation', status: 'failed', cwd: '/', costUsd: 4, createdAt: ago(10 * DAY) },
    { id: randomUUID(), name: 'chat', kind: 'general_chat', status: 'needs_attention', cwd: '/', costUsd: 0.5, createdAt: ago(3 * HOUR) },
    { id: randomUUID(), name: 'ancient', kind: 'general_chat', status: 'completed', cwd: '/', costUsd: 100, createdAt: ago(40 * DAY) }
  ])

  stats = await loadDashboardStats(db.orm, NOW)
})
afterAll(async () => db.close())

describe('loadDashboardStats', () => {
  it('counts signatures per status and the ticketed ones', () => {
    expect(stats.signatureStatuses).toEqual({ new: 1, ticketed: 1, not_a_bug: 1, baseline: 1, resolved: 1 })
    expect(stats.ticketed).toBe(1)
  })

  it('sums occurrences per hour over the last 24 hours, oldest first, with empty hours as zero', () => {
    expect(stats.hourlyOccurrences).toHaveLength(24)
    expect(stats.hourlyOccurrences[0]!.start).toBe('2026-11-19T16:00:00.000Z')
    expect(stats.hourlyOccurrences.slice(-4)).toEqual([
      { start: '2026-11-20T12:00:00.000Z', count: 20 },
      { start: '2026-11-20T13:00:00.000Z', count: 0 },
      { start: '2026-11-20T14:00:00.000Z', count: 2 },
      { start: '2026-11-20T15:00:00.000Z', count: 7 }
    ])
    expect(stats.hourlyOccurrences.reduce((n, h) => n + h.count, 0)).toBe(29)
  })

  it('counts new signatures per local day over the last 14 days, without the baseline', () => {
    expect(stats.dailyNewSignatures).toHaveLength(14)
    expect(stats.dailyNewSignatures[0]!.day).toBe('2026-11-07')
    expect(stats.dailyNewSignatures.slice(-2)).toEqual([
      { day: '2026-11-19', count: 2 },
      { day: '2026-11-20', count: 1 }
    ])
    expect(stats.dailyNewSignatures.reduce((n, d) => n + d.count, 0)).toBe(3)
  })

  it('ranks services by occurrences in the last 24 hours', () => {
    expect(stats.topServices).toEqual([
      { service: 'svc-b', occurrences: 22, signatures: 1 },
      { service: 'svc-a', occurrences: 7, signatures: 1 }
    ])
  })

  it('counts the verdict of each investigated signature', () => {
    expect(stats.verdicts).toEqual({ bug: 1, not_a_bug: 1 })
  })

  it('counts investigations per status and in the last 7 days, leaving chats out', () => {
    expect(stats.investigations).toEqual({ statuses: { completed: 1, waiting_human: 1, failed: 1 }, last7d: 2 })
  })

  it('sums the Claude cost of every run in the last 7 and 30 days', () => {
    expect(stats.costUsd.last7d).toBeCloseTo(2.25)
    expect(stats.costUsd.last30d).toBeCloseTo(6.25)
  })

  it('lists runs that need the engineer, newest first', () => {
    expect(stats.attention.map((r) => [r.id, r.name, r.status])).toEqual([
      [waitingRunId, 'inv waiting', 'waiting_human'],
      [expect.any(String), 'chat', 'needs_attention']
    ])
  })

  it('summarizes each pipeline over the last 24 hours', () => {
    expect(stats.pipelines).toEqual([
      {
        id: activeId,
        name: 'active-one',
        status: 'active',
        ticks24h: 3,
        failedTicks24h: 1,
        events24h: 15,
        newSignatures24h: 3,
        lastTickAt: ago(10 * 60_000).toISOString(),
        lastError: 'datadog timeout'
      },
      expect.objectContaining({ name: 'draft-one', status: 'draft', ticks24h: 0, events24h: 0, lastTickAt: null, lastError: null })
    ])
  })
})
