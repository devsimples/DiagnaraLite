import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CheckedFinding } from '@shared/reviews'
import type { LiteDatabase } from '../src/main/db/client'
import { pipelines } from '../src/main/db/schema'
import { SignatureStore } from '../src/main/signatures/store'
import { freshTestDatabase } from './helpers/test-db'

let db: LiteDatabase
let store: SignatureStore
let pipelineId: string
const NOW = new Date('2026-11-30T08:00:00Z')

beforeAll(async () => {
  db = await freshTestDatabase()
  store = new SignatureStore(db.orm)
  const [row] = await db.orm.insert(pipelines).values({ name: 'checkout-weekly', yaml: 'x' }).returning({ id: pipelines.id })
  pipelineId = row!.id
})
afterAll(async () => db.close())

const finding = (id: string, over: Partial<CheckedFinding> = {}): CheckedFinding => ({
  id,
  title: `Title of ${id}`,
  status: 'proven',
  change: 'new',
  severity: 'blocker',
  envs: ['prod'],
  evidence: {
    samples: [{ ts: '2026-11-29T10:00:00Z', env: 'prod', attributes: {}, message: '409 name in use', traceId: null, link: null }],
    notExpected: 'not on the noise list',
    mechanism: { repo: 'checkout', path: 'src/A.java', line: 10, sha: 'abc1234' },
    divergence: null,
    blastRadius: { calls: 40, tenants: 3, envs: ['prod'], prodExposed: true },
    build: { sampleVersions: ['2.1.0'], fixVersion: null, fixDeployed: null }
  },
  recheck: { type: 'logs', query: `service:checkout @finding:${id}` },
  ticket: { action: 'draft', key: null, draftMarkdown: 'h2. Steps' },
  missing: [],
  ...over
})

describe('SignatureStore findings', () => {
  it('keeps matching the same card after the pipeline is renamed', async () => {
    const [other] = await db.orm.insert(pipelines).values({ name: 'billing-weekly', yaml: 'x' }).returning({ id: pipelines.id })
    const first = await store.upsertFinding(other!.id, 'billing-weekly', finding('slow-invoice'), NOW)
    await store.renamePipelineFindings(other!.id, 'billing-weekly', 'billing-review')
    const again = await store.upsertFinding(other!.id, 'billing-review', finding('slow-invoice'), NOW)
    expect(again).toMatchObject({ created: false, signature: { id: first.signature.id, fingerprint: 'finding:billing-review:slow-invoice' } })
  })

  it('stores a proven finding as a new card with a verdict the board can show', async () => {
    const r = await store.upsertFinding(pipelineId, 'checkout-weekly', finding('put-409'), NOW)
    expect(r.created).toBe(true)
    expect(r.signature).toMatchObject({
      kind: 'finding',
      fingerprint: 'finding:checkout-weekly:put-409',
      status: 'new',
      normalizedMessage: 'Title of put-409',
      env: 'prod',
      occurrences: 40,
      firstPipelineId: pipelineId,
      verdict: { verdict: 'bug', severity: 'critical', title: 'Title of put-409', ticketBodyMarkdown: 'h2. Steps' }
    })
  })

  it('stores a suspected finding in its own status', async () => {
    const r = await store.upsertFinding(pipelineId, 'checkout-weekly', finding('maybe-drift', { status: 'suspected', missing: ['build check'] }), NOW)
    expect(r.signature.status).toBe('suspected')
  })

  it('updates the same card when the next review reports the same id, and reopens a resolved one', async () => {
    const first = await store.upsertFinding(pipelineId, 'checkout-weekly', finding('comes-back'), NOW)
    await store.setStatus(first.signature.id, 'resolved')
    const again = await store.upsertFinding(pipelineId, 'checkout-weekly', finding('comes-back', { title: 'Better title' }), new Date('2026-12-07T08:00:00Z'))
    expect(again).toMatchObject({ created: false, regression: true })
    expect(again.signature).toMatchObject({ id: first.signature.id, status: 'regression', normalizedMessage: 'Better title', occurrences: 80 })
  })

  it('keeps a status the engineer chose', async () => {
    const first = await store.upsertFinding(pipelineId, 'checkout-weekly', finding('not-ours'), NOW)
    await store.setStatus(first.signature.id, 'not_a_bug')
    const again = await store.upsertFinding(pipelineId, 'checkout-weekly', finding('not-ours'), NOW)
    expect(again.signature.status).toBe('not_a_bug')
  })

  it('quiets an open finding the review reports as fixed', async () => {
    await store.upsertFinding(pipelineId, 'checkout-weekly', finding('gets-fixed'), NOW)
    const fixed = await store.upsertFinding(pipelineId, 'checkout-weekly', finding('gets-fixed', { change: 'fixed' }), NOW)
    expect(fixed.signature.status).toBe('quiet')
  })

  it('lists the findings the next pre-check should check again', async () => {
    const withFix = finding('has-fix', { evidence: { ...finding('x').evidence, build: { sampleVersions: ['2.1.0'], fixVersion: '2.2.0', fixDeployed: false } } })
    await store.upsertFinding(pipelineId, 'checkout-weekly', withFix, NOW)
    const open = await store.openFindings(pipelineId)
    expect(open.map((f) => f.findingId).sort()).toEqual(['comes-back', 'gets-fixed', 'has-fix', 'maybe-drift', 'put-409'])
    expect(open.find((f) => f.findingId === 'has-fix')).toMatchObject({ status: 'new', fixVersion: '2.2.0', recheck: { type: 'logs', query: 'service:checkout @finding:has-fix' } })
  })
})
