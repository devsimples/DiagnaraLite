import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { LogEvent } from '@shared/signals'
import type { Verdict } from '@shared/verdict'
import type { LiteDatabase } from '../src/main/db/client'
import { pipelines, runs } from '../src/main/db/schema'
import { SignatureStore, type SignatureGroup } from '../src/main/signatures/store'
import { freshTestDatabase } from './helpers/test-db'

let db: LiteDatabase
let store: SignatureStore
let pipelineId: string

beforeAll(async () => {
  db = await freshTestDatabase()
  store = new SignatureStore(db.orm)
  const [row] = await db.orm.insert(pipelines).values({ name: 'p1', yaml: 'x' }).returning({ id: pipelines.id })
  pipelineId = row!.id
})
afterAll(async () => db.close())

const ev = (id: string, ts: string): LogEvent => ({
  id, ts, service: 'svc', env: 'prod', status: 'error', errorKind: 'Boom', errorMessage: 'boom 1', logger: null, traceId: null, stack: []
})
const group = (fingerprint: string, events: LogEvent[]): SignatureGroup => ({
  fingerprint, normalizedMessage: 'boom <n>', service: 'svc', env: 'prod', errorKind: 'Boom', events
})

describe('SignatureStore.ingest', () => {
  it('creates a new signature once and counts later occurrences', async () => {
    const first = await store.ingest(pipelineId, [group('f1', [ev('a', '2026-11-18T10:00:10Z'), ev('b', '2026-11-18T10:00:40Z')])], { baseline: false })
    expect(first.created.map((s) => s.fingerprint)).toEqual(['f1'])
    expect(first.created[0]).toMatchObject({ status: 'new', occurrences: 2, baseline: false, service: 'svc' })

    // When Lite recorded the card, not when the error happened.
    const recordedAt = Date.parse(first.created[0]!.createdAt)
    expect(Math.abs(recordedAt - Date.now())).toBeLessThan(60_000)

    const second = await store.ingest(pipelineId, [group('f1', [ev('c', '2026-11-18T10:05:00Z')])], { baseline: false })
    expect(second.created).toEqual([])
    const [sig] = await store.list({ limit: 10 })
    expect(sig).toMatchObject({ fingerprint: 'f1', occurrences: 3, lastSeen: '2026-11-18T10:05:00.000Z', firstSeen: '2026-11-18T10:00:10.000Z' })
  })

  it('records baseline signatures without reporting them as new', async () => {
    const r = await store.ingest(pipelineId, [group('f-base', [ev('d', '2026-11-17T10:00:00Z')])], { baseline: true })
    expect(r.created).toEqual([])
    const sig = (await store.list({ limit: 50 })).find((s) => s.fingerprint === 'f-base')
    expect(sig).toMatchObject({ status: 'baseline', baseline: true })
  })

  it('turns a resolved signature into a regression when it shows up again', async () => {
    await store.ingest(pipelineId, [group('f2', [ev('e', '2026-11-18T11:00:00Z')])], { baseline: false })
    const sig = (await store.list({ limit: 50 })).find((s) => s.fingerprint === 'f2')!
    await store.setStatus(sig.id, 'resolved')
    const r = await store.ingest(pipelineId, [group('f2', [ev('f', '2026-11-18T12:00:00Z')])], { baseline: false })
    expect(r.regressions.map((s) => s.fingerprint)).toEqual(['f2'])
    expect((await store.get(sig.id))?.status).toBe('regression')
  })

  it('reports a regression only on the tick where it came back', async () => {
    await store.ingest(pipelineId, [group('f5', [ev('j', '2026-11-18T15:00:00Z')])], { baseline: false })
    const sig = (await store.list({ limit: 50 })).find((s) => s.fingerprint === 'f5')!
    await store.setStatus(sig.id, 'resolved')
    const first = await store.ingest(pipelineId, [group('f5', [ev('k', '2026-11-18T15:10:00Z')])], { baseline: false })
    const second = await store.ingest(pipelineId, [group('f5', [ev('l', '2026-11-18T15:12:00Z')])], { baseline: false })
    expect(first.regressions.map((s) => s.fingerprint)).toEqual(['f5'])
    expect(second.regressions).toEqual([])
  })

  it('keeps per-minute hit counts for the chart', async () => {
    await store.ingest(pipelineId, [group('f3', [ev('g', '2026-11-18T13:00:05Z'), ev('h', '2026-11-18T13:00:50Z'), ev('i', '2026-11-18T13:02:00Z')])], { baseline: false })
    const sig = (await store.list({ limit: 50 })).find((s) => s.fingerprint === 'f3')!
    const hits = await store.hits(sig.id, new Date('2026-11-18T12:59:00Z'), new Date('2026-11-18T13:03:00Z'))
    expect(hits).toEqual([0, 2, 0, 1])
  })

  it('keeps at most five sample events', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ev(`s${i}`, `2026-11-18T14:00:0${i}Z`))
    await store.ingest(pipelineId, [group('f4', many)], { baseline: false })
    const sig = (await store.list({ limit: 50 })).find((s) => s.fingerprint === 'f4')!
    expect((await store.samples(sig.id)).map((e) => e.id)).toEqual(['s0', 's1', 's2', 's3', 's4'])
  })
})

describe('SignatureStore verdicts', () => {
  const verdict: Verdict = {
    verdict: 'bug', duplicateOfSignatureId: null, severity: 'high', title: 'Boom on checkout', summary: 's', rootCauseHypothesis: 'r',
    confidence: 0.7, evidence: [], suggestedFix: null, ticketBodyMarkdown: 'b', ticket: { action: 'created', key: 'AAA-9' }
  }

  it('stores the verdict and the new status, but not the ticket the verdict mentions', async () => {
    const { created } = await store.ingest(pipelineId, [group('f-verdict', [ev('v1', '2026-11-18T11:00:00Z')])], { baseline: false })
    const id = created[0]!.id
    await store.setVerdict(id, verdict, 'triaged')
    expect(await store.get(id)).toMatchObject({ status: 'triaged', jiraKey: null, verdict: { title: 'Boom on checkout', severity: 'high' } })
  })

  it('links a ticket and moves the signature to ticketed', async () => {
    const { created } = await store.ingest(pipelineId, [group('f-link', [ev('l1', '2026-11-18T11:00:00Z')])], { baseline: false })
    const id = created[0]!.id
    await store.linkTicket(id, 'CHK-7', 'sandbox://CHK-7')
    expect(await store.get(id)).toMatchObject({ status: 'ticketed', jiraKey: 'CHK-7' })
  })

  it('searches signatures by message words and service', async () => {
    const g = { ...group('f-search', [ev('s1', '2026-11-18T11:00:00Z')]), normalizedMessage: 'payment declined for order <n>', service: 'pay' }
    await store.ingest(pipelineId, [g], { baseline: false })
    expect((await store.search({ text: 'DECLINED' })).map((s) => s.fingerprint)).toContain('f-search')
    expect((await store.search({ text: 'declined', service: 'other' })).map((s) => s.fingerprint)).not.toContain('f-search')
    expect((await store.search({ text: 'payment order declined' })).map((s) => s.fingerprint)).toContain('f-search')
  })

  it('searches signatures by status and by linked ticket', async () => {
    const { created } = await store.ingest(
      pipelineId,
      [group('f-filter-a', [ev('fa', '2026-11-18T11:00:00Z')]), group('f-filter-b', [ev('fb', '2026-11-18T11:00:00Z')])],
      { baseline: false }
    )
    const [a, b] = created
    await store.linkTicket(a!.id, 'INC-42', null)
    await store.linkTicket(b!.id, 'INC-43', null)
    await store.setStatus(b!.id, 'resolved')
    expect((await store.search({ ticket: 'inc-42' })).map((s) => s.fingerprint)).toEqual(['f-filter-a'])
    const ticketed = (await store.search({ statuses: ['ticketed'] })).map((s) => s.fingerprint)
    expect(ticketed).toContain('f-filter-a')
    expect(ticketed).not.toContain('f-filter-b')
  })

  it('shows the latest run of each signature', async () => {
    const { created } = await store.ingest(pipelineId, [group('f-run', [ev('r1', '2026-11-18T11:00:00Z')])], { baseline: false })
    const id = created[0]!.id
    expect((await store.get(id))?.latestRunId).toBeNull()
    const runId = randomUUID()
    await db.orm.insert(runs).values({ id: runId, name: 'n', kind: 'investigation', status: 'queued', cwd: '/', signatureId: id })
    expect((await store.get(id))?.latestRunId).toBe(runId)
    expect((await store.list({ limit: 300 })).find((s) => s.id === id)?.latestRunId).toBe(runId)
  })
})
