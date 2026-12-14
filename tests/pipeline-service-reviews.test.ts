import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { PrecheckSnapshot } from '@shared/reviews'
import type { LiteDatabase } from '../src/main/db/client'
import { PipelineService } from '../src/main/pipelines/service'
import { MemorySecretStore } from '../src/main/sources/datadog/oauth'
import { ReviewRepository } from '../src/main/reviews/repo'
import { freshTestDatabase } from './helpers/test-db'

const dir = mkdtempSync(join(tmpdir(), 'lite-svc-reviews-'))
const catalogPath = join(dir, 'catalog.yaml')
writeFileSync(
  catalogPath,
  ['log_sources:', '  datadog-prod:', '    provider: datadog', '    site: US1', '  nr:', '    provider: newrelic', '    region: US', '    account_id: 1', 'apps:', '  checkout:', '    repo: /dev/checkout', ''].join('\n')
)

let db: LiteDatabase
let service: PipelineService
let counter = 0
const started: string[] = []

const review = (name: string, connection = 'datadog-prod') => `version: 1
kind: review
name: ${name}
workspace: checkout
schedule: "0 8 * * MON"
source:
  connection: ${connection}
  dashboard: abc-def
review:
  prompt: Weekly review.
  max_budget_usd: 5
`

const snapshot: PrecheckSnapshot = {
  from: '2026-11-23T08:00:00.000Z',
  to: '2026-11-30T08:00:00.000Z',
  ranAt: '2026-11-30T08:00:01.000Z',
  dashboardTitle: 'Checkout health',
  series: [],
  rechecks: [],
  brokenQueries: [],
  worthReviewing: true,
  reasons: ['first review of this pipeline']
}

beforeAll(async () => {
  db = await freshTestDatabase()
})
afterAll(async () => {
  await service?.stop()
  await db.close()
})
beforeEach(() => {
  started.length = 0
  service = new PipelineService({ orm: db.orm, secrets: new MemorySecretStore(), homeDir: dir, appRoot: dir, catalogPath, oauthCallbackPort: 0, openBrowser: () => {} })
  service.attachReviews({
    runNow: async (id) => {
      started.push(id)
      return 'review-1'
    },
    dryRun: async () => snapshot,
    nextRunAt: () => '2026-12-07T11:00:00.000Z'
  })
})

describe('PipelineService with review pipelines', () => {
  it('validates the log source of a review against the catalog', () => {
    expect(service.validate(review(`r-${++counter}`, 'nowhere')).errors).toContainEqual({ path: 'source.connection', message: expect.stringMatching(/not a log source/) })
    expect(service.validate(review(`r-${++counter}`, 'nr')).errors).toContainEqual({ path: 'source.connection', message: expect.stringMatching(/Datadog/) })
    expect(service.validate(review(`r-${++counter}`)).ok).toBe(true)
  })

  it('lists a review with its schedule and next run once active', async () => {
    const p = await service.create(review(`r-${++counter}`))
    expect(p).toMatchObject({ kind: 'review', schedule: '0 8 * * MON', query: null, connection: 'datadog-prod' })
    await service.activate(p.id)
    const listed = (await service.list()).find((x) => x.id === p.id)
    expect(listed).toMatchObject({ status: 'active', nextRunAt: '2026-12-07T11:00:00.000Z' })
    // Activating a review does not start one: the schedule or Run now does.
    expect(started).toEqual([])
  })

  it('runs a review now through the reviewer', async () => {
    const p = await service.create(review(`r-${++counter}`))
    await service.runNow(p.id)
    expect(started).toEqual([p.id])
  })

  it('describes a review for the chat card', async () => {
    const p = await service.create(review(`r-${++counter}`))
    const card = await service.review(p.id)
    expect(card.problems).toEqual([])
    expect(card.lines.join('\n')).toMatch(/0 8 \* \* MON/)
    expect(card.lines.join('\n')).toMatch(/\$5/)
  })

  it('dry-runs a review as its pre-check', async () => {
    const p = await service.create(review(`r-${++counter}`))
    expect(await service.reviewDryRun(p.id)).toEqual(snapshot)
    expect(await service.kindOf(p.id)).toBe('review')
  })

  it('lists a review pipeline as running while one of its reviews is open', async () => {
    const p = await service.create(review(`r-${++counter}`))
    expect((await service.list()).find((x) => x.id === p.id)?.running).toBe(false)

    const reviews = new ReviewRepository(db.orm)
    const now = new Date()
    const id = await reviews.create({ pipelineId: p.id, trigger: 'manual', windowStart: now, windowEnd: now, createdAt: now })
    expect((await service.list()).find((x) => x.id === p.id)?.running).toBe(true)

    await reviews.update(id, { status: 'done', finishedAt: new Date() })
    expect((await service.list()).find((x) => x.id === p.id)?.running).toBe(false)
  })
})
