import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { LogEvent } from '@shared/signals'
import type { LiteDatabase } from '../src/main/db/client'
import { PipelineRepository } from '../src/main/pipelines/repo'
import { Poller, OVERLAP_MS } from '../src/main/pipelines/poller'
import { SignatureStore } from '../src/main/signatures/store'
import type { PollParams, PollResult } from '../src/main/sources/datadog/poll-script'
import { freshTestDatabase } from './helpers/test-db'

class FakeSource {
  calls: PollParams[] = []
  next: PollResult[] = []
  error?: Error
  async poll(params: PollParams): Promise<PollResult> {
    this.calls.push(params)
    if (this.error) throw this.error
    return this.next.shift() ?? { events: [], truncated: false, warnings: [] }
  }
}

const yaml = (name: string, extra = '') => `
version: 1
name: ${name}
source:
  type: datadog_mcp
  query: "service:svc status:error"
  interval: 2m
  lookback: 10m
${extra}`

const ev = (id: string, ts: string, message = 'boom 1'): LogEvent => ({
  id, ts, service: 'svc', env: 'prod', status: 'error', errorKind: 'Boom', errorMessage: message, logger: null, traceId: null, stack: []
})

let db: LiteDatabase
let repo: PipelineRepository
let store: SignatureStore
let source: FakeSource
let poller: Poller

beforeAll(async () => {
  db = await freshTestDatabase()
  repo = new PipelineRepository(db.orm)
  store = new SignatureStore(db.orm)
})
afterAll(async () => db.close())
beforeEach(() => {
  source = new FakeSource()
  poller = new Poller(repo, store, () => source)
})

describe('PipelineRepository', () => {
  it('creates a draft from valid YAML and rejects invalid YAML with the errors', async () => {
    const created = await repo.create(yaml('repo-a'))
    expect(created).toMatchObject({ name: 'repo-a', status: 'draft' })
    await expect(repo.create('version: 1\nname: Bad')).rejects.toThrow(/name/)
  })
})

describe('Poller.tick', () => {
  it('polls the lookback window the first time, groups events by fingerprint and reports new signatures', async () => {
    const p = await repo.create(yaml('tick-a'))
    source.next.push({ events: [ev('1', '2026-11-18T10:01:00Z', 'boom 1'), ev('2', '2026-11-18T10:02:00Z', 'boom 2'), ev('3', '2026-11-18T10:03:00Z', 'other')], truncated: false, warnings: [] })
    const now = new Date('2026-11-18T10:10:00Z')
    const r = await poller.tick(p.id, now)
    expect(source.calls[0]).toMatchObject({ query: 'service:svc status:error', from: '2026-11-18T10:00:00.000Z', to: '2026-11-18T10:10:00.000Z' })
    expect(r.eventsFetched).toBe(3)
    expect(r.created.map((s) => s.normalizedMessage).sort()).toEqual(['boom <n>', 'other'])
    const [tick] = await repo.ticks(p.id, 1)
    expect(tick).toMatchObject({ eventsFetched: 3, newSignatures: 2, error: null })
  })

  it('folds "Stack trace:" log lines into the error of the same trace', async () => {
    const p = await repo.create(yaml('tick-trace'))
    const error = { ...ev('t1', '2026-11-18T10:05:00Z', 'Access denied for trace test'), traceId: 'tr-1' }
    const stack = { ...ev('t2', '2026-11-18T10:05:00Z', 'Stack trace:'), traceId: 'tr-1', stack: ['at com.acme.Guard.check(Guard.java:12)'] }
    source.next.push({ events: [error, stack], truncated: false, warnings: [] })
    const r = await poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))
    expect(r.created.map((s) => s.normalizedMessage)).toEqual(['Access denied for trace test'])
    expect((await store.samples(r.created[0]!.id))[0]?.stack).toEqual(['at com.acme.Guard.check(Guard.java:12)'])
  })

  it('continues from the last window with an overlap and skips events it already saw', async () => {
    const p = await repo.create(yaml('tick-b'))
    source.next.push({ events: [ev('a', '2026-11-18T10:09:30Z', 'only in tick b')], truncated: false, warnings: [] })
    await poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))
    source.next.push({ events: [ev('a', '2026-11-18T10:09:30Z', 'only in tick b'), ev('b', '2026-11-18T10:11:00Z', 'only in tick b')], truncated: false, warnings: [] })
    const r = await poller.tick(p.id, new Date('2026-11-18T10:12:00Z'))
    expect(source.calls[1]?.from).toBe(new Date(new Date('2026-11-18T10:10:00Z').getTime() - OVERLAP_MS).toISOString())
    expect(r.eventsFetched).toBe(1)
    const sig = (await store.list({ limit: 50 })).find((s) => s.normalizedMessage === 'only in tick b')
    expect(sig?.occurrences).toBe(2)
  })

  it('only moves the window to the last event read when the page budget was exhausted, and goes on from there without overlap', async () => {
    const p = await repo.create(yaml('tick-c'))
    source.next.push({ events: [ev('x', '2026-11-18T10:03:00Z')], truncated: true, warnings: [] })
    await poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))
    await poller.tick(p.id, new Date('2026-11-18T10:12:00Z'))
    expect(source.calls[1]?.from).toBe('2026-11-18T10:03:00.000Z')
  })

  it('keeps moving forward through a burst that fills the page budget with events it already saw', async () => {
    const p = await repo.create(yaml('tick-burst'))
    const burst = [ev('b1', '2026-11-18T10:03:00Z'), ev('b2', '2026-11-18T10:03:00Z')]
    for (let i = 0; i < 4; i++) source.next.push({ events: burst, truncated: true, warnings: [] })
    for (let i = 0; i < 4; i++) await poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))
    const starts = source.calls.map((c) => new Date(c.from).getTime())
    for (let i = 1; i < starts.length; i++) expect(starts[i]).toBeGreaterThan(starts[i - 1]!)
  })

  it('never moves the window back when a truncated read ends before the last window did', async () => {
    const p = await repo.create(yaml('tick-back'))
    await poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))
    source.next.push({ events: [ev('c1', '2026-11-18T10:08:30Z')], truncated: true, warnings: [] })
    await poller.tick(p.id, new Date('2026-11-18T10:12:00Z'))
    await poller.tick(p.id, new Date('2026-11-18T10:14:00Z'))
    expect(source.calls[2]?.from).toBe('2026-11-18T10:10:00.000Z')
  })

  it('records the error on the tick and keeps the cursor when the source fails', async () => {
    const p = await repo.create(yaml('tick-d'))
    source.error = new Error('Sign in to Datadog in Settings to start polling.')
    await expect(poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))).rejects.toThrow(/Sign in/)
    const [tick] = await repo.ticks(p.id, 1)
    expect(tick?.error).toMatch(/Sign in/)
    expect(await repo.cursor(p.id)).toBeNull()
  })

  it('finishes the tick with the error when storing the signatures fails', async () => {
    const p = await repo.create(yaml('tick-ingest'))
    const failing = { ingest: async () => Promise.reject(new Error('connection lost')) } as unknown as SignatureStore
    poller = new Poller(repo, failing, () => source)
    source.next.push({ events: [ev('i1', '2026-11-18T10:05:00Z')], truncated: false, warnings: [] })
    await expect(poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))).rejects.toThrow(/connection lost/)
    const [tick] = await repo.ticks(p.id, 1)
    expect(tick).toMatchObject({ error: 'connection lost', finishedAt: expect.any(String) })
  })
})

describe('Poller.activate', () => {
  it('records the baseline window as known errors and then activates the pipeline', async () => {
    const p = await repo.create(yaml('base-a', 'baseline:\n  since: "2026-11-18T09:00:00Z"\n  window: 1h'))
    source.next.push({ events: [ev('old', '2026-11-18T08:30:00Z', 'known problem')], truncated: false, warnings: [] })
    await poller.activate(p.id)
    expect(source.calls[0]).toMatchObject({ from: '2026-11-18T08:00:00.000Z', to: '2026-11-18T09:00:00.000Z' })
    expect((await repo.get(p.id))?.status).toBe('active')

    source.next.push({ events: [ev('new', '2026-11-18T10:05:00Z', 'known problem')], truncated: false, warnings: [] })
    const r = await poller.tick(p.id, new Date('2026-11-18T10:10:00Z'))
    expect(r.created).toEqual([])
  })

  it('does not record the baseline twice when reactivated', async () => {
    const p = await repo.create(yaml('base-b', 'baseline:\n  since: "2026-11-18T09:00:00Z"\n  window: 1h'))
    await poller.activate(p.id)
    await repo.setStatus(p.id, 'paused')
    await poller.activate(p.id)
    expect(source.calls).toHaveLength(1)
  })
})
