import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Catalog } from '@shared/catalog'
import type { LiteDatabase } from '../src/main/db/client'
import { PipelineRepository } from '../src/main/pipelines/repo'
import type { PrecheckApi } from '../src/main/reviews/precheck'
import { ReviewRepository } from '../src/main/reviews/repo'
import { Reviewer } from '../src/main/reviews/reviewer'
import { RunEngine } from '../src/main/runs/engine'
import { RunRepository } from '../src/main/runs/repo'
import { SignatureStore } from '../src/main/signatures/store'
import { FakeLauncher, type FakeProcess } from './helpers/fake-claude'
import { freshTestDatabase } from './helpers/test-db'

let db: LiteDatabase
let pipelines: PipelineRepository
let signatures: SignatureStore
let runs: RunRepository
let reviews: ReviewRepository
let launcher: FakeLauncher
let engine: RunEngine
let reviewer: Reviewer
let reviewsDir: string
let now: Date
let metricValue: number
let counter = 0
const catalog: Catalog = { apps: { checkout: { repo: '/dev/checkout' } }, databases: {}, ticketing: {}, mcpServers: {}, profiles: {}, logSources: {} }

const api: PrecheckApi = {
  dashboard: async () => ({ title: 'Checkout health', widgets: [{ definition: { title: 'Errors', requests: [{ q: 'sum:checkout.errors{*}.as_count()' }] } }] }),
  // The current window reports `metricValue`; the window before it always 10.
  queryMetrics: async (_q, from) => [{ scope: '*', points: [from.getTime() < now.getTime() - 8 * 86_400_000 ? 10 : metricValue] }],
  countLogs: async () => 0
}

beforeAll(async () => {
  db = await freshTestDatabase()
  pipelines = new PipelineRepository(db.orm)
  signatures = new SignatureStore(db.orm)
  runs = new RunRepository(db.orm)
  reviews = new ReviewRepository(db.orm)
  reviewsDir = mkdtempSync(join(tmpdir(), 'lite-reviews-'))
})
afterAll(async () => {
  reviewer?.stop()
  rmSync(reviewsDir, { recursive: true, force: true })
  await db.close()
})
beforeEach(() => {
  reviewer?.stop()
  now = new Date(2026, 10, 30, 9, 0) // Monday 09:00 local
  metricValue = 10
  launcher = new FakeLauncher()
  engine = new RunEngine(runs, launcher, { defaultCwd: '/app', idleCloseMs: 60_000 })
  reviewer = new Reviewer({
    pipelines,
    reviews,
    signatures,
    runs,
    engine,
    catalog: () => catalog,
    precheckApi: async () => api,
    dashboardUrl: (_c, id) => `https://app.example.test/dashboard/${id}`,
    appRoot: '/app',
    reviewsDir,
    now: () => now
  })
  reviewer.start()
})

const yaml = (name: string, extra = '') => `version: 1
kind: review
name: ${name}
workspace: checkout
schedule: "0 8 * * MON"
source:
  connection: datadog-us1
  dashboard: abc-def
review:
  prompt: Weekly review of checkout.
  max_budget_usd: 5
${extra}`

async function activeReview(extra = ''): Promise<{ id: string; name: string }> {
  const name = `review-${++counter}`
  const p = await pipelines.create(yaml(name, extra))
  await pipelines.setStatus(p.id, 'active')
  return { id: p.id, name }
}

const resultOutput = (findings: unknown[]) => ({
  verdict: 'Two holes left.',
  builds: { prod: '2.1.0' },
  findings,
  ruled_out: [],
  proposed_noise: [{ attribute: 'tenant', value: 'e2e-bot', reason: 'automation' }],
  gates: [],
  skipped: [],
  broken_queries: [],
  attachments: [{ name: 'repair/acme.sql', content: 'begin; rollback;' }, { name: '../escape.sql', content: 'nope' }],
  report_markdown: '# Weekly review\n\nTwo holes left.'
})

const provenFinding = {
  id: 'put-409',
  title: 'PUT returns 409',
  status: 'proven',
  change: 'new',
  severity: 'blocker',
  envs: ['prod'],
  evidence: {
    samples: [{ ts: '2026-11-29T10:00:00Z', env: 'prod', attributes: {}, message: '409', trace_id: null, link: null }],
    not_expected: 'not noise',
    mechanism: { repo: 'checkout', path: 'A.java', line: 3, sha: 'abc' },
    divergence: null,
    blast_radius: { calls: 7, tenants: 2, envs: ['prod'], prod_exposed: true },
    build: { sample_versions: ['2.1.0'], fix_version: null, fix_deployed: null }
  },
  recheck: { type: 'logs', query: 'service:checkout @status:409', live_above: null },
  ticket: { action: 'draft', key: null, draft_markdown: 'h2. PUT returns 409' }
}

const finish = (p: FakeProcess, structured?: object) => {
  p.emit({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 1.5, ...(structured ? { structured_output: structured } : {}) })
  p.exit(0)
}

const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await engine.settle()
    await reviewer.settle()
  }
}

describe('Reviewer', () => {
  it('opens the first review, then stores its findings, report and drafts', async () => {
    const p = await activeReview()
    const reviewId = await reviewer.runNow(p.id)
    await settle()

    expect(launcher.launched).toHaveLength(1)
    expect(launcher.last.spec).toMatchObject({ cwd: '/dev/checkout', maxBudgetUsd: 5, permissionPromptsNone: true })
    expect(launcher.last.sent[0]).toContain('Weekly review of checkout.')
    expect(launcher.last.sent[0]).toContain('first review of this pipeline')
    expect(launcher.last.sent[0]).toContain('https://app.example.test/dashboard/abc-def')
    expect(await reviewer.get(reviewId)).toMatchObject({ status: 'reviewing', trigger: 'manual', pipelineName: p.name })

    finish(launcher.last, resultOutput([provenFinding]))
    await settle()

    const done = await reviewer.get(reviewId)
    expect(done).toMatchObject({ status: 'done', reportMarkdown: '# Weekly review\n\nTwo holes left.' })
    expect(done?.result?.proposedNoise).toEqual([{ attribute: 'tenant', value: 'e2e-bot', reason: 'automation' }])
    const card = (await signatures.search({ text: 'PUT returns 409' }))[0]
    expect(card).toMatchObject({ kind: 'finding', status: 'new', fingerprint: `finding:${p.name}:put-409`, firstPipelineId: p.id })

    const folder = done?.folder ?? ''
    expect(readFileSync(join(folder, 'REPORT.md'), 'utf8')).toContain('Two holes left.')
    expect(readFileSync(join(folder, 'tickets', 'put-409.md'), 'utf8')).toBe('h2. PUT returns 409')
    expect(readFileSync(join(folder, 'repair', 'acme.sql'), 'utf8')).toBe('begin; rollback;')
    expect(() => readFileSync(join(folder, '..', 'escape.sql'))).toThrow()
  })

  it('starts a review when the schedule passed since activation, once', async () => {
    const p = await activeReview()
    // Activated last week, so this Monday 08:00 is due.
    // From the test clock, not the database's: the real date keeps moving past it.
    const activated = new Date(now.getTime() - 5 * 86_400_000).toISOString()
    await db.orm.execute(`update pipelines set updated_at = '${activated}' where id = '${p.id}'`)
    await reviewer.check()
    await reviewer.check()
    await settle()
    const list = (await reviewer.list(50)).filter((r) => r.pipelineId === p.id)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ trigger: 'schedule', status: 'reviewing' })
    finish(launcher.last, resultOutput([]))
    await settle()
  })

  it('skips Claude when nothing changed since the last review', async () => {
    const p = await activeReview()
    await reviewer.runNow(p.id)
    await settle()
    finish(launcher.last, resultOutput([]))
    await settle()

    now = new Date(2026, 11, 7, 9, 0)
    const second = await reviewer.runNow(p.id)
    await settle()
    expect(launcher.launched).toHaveLength(1)
    expect(await reviewer.get(second)).toMatchObject({ status: 'skipped_no_changes', runId: null, precheck: { worthReviewing: false } })
  })

  it('opens the next review when a metric moved, with the window since the last one', async () => {
    const p = await activeReview()
    const first = await reviewer.runNow(p.id)
    await settle()
    finish(launcher.last, resultOutput([provenFinding]))
    await settle()

    now = new Date(2026, 11, 7, 9, 0)
    metricValue = 500
    const second = await reviewer.runNow(p.id)
    await settle()
    expect(launcher.launched).toHaveLength(2)
    const r = await reviewer.get(second)
    expect(r?.windowStart).toBe((await reviewer.get(first))?.windowEnd)
    expect(launcher.last.sent[0]).toContain('1 metric series changed')
    expect(launcher.last.sent[0]).toContain('`put-409` PUT returns 409')
    finish(launcher.last, resultOutput([]))
    await settle()
  })

  it('fails the review when the session ends without the structured result', async () => {
    const p = await activeReview()
    const id = await reviewer.runNow(p.id)
    await settle()
    finish(launcher.last)
    await settle()
    expect(await reviewer.get(id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/structured result/) })
  })

  it('returns the running review instead of starting a second one', async () => {
    const p = await activeReview()
    const a = await reviewer.runNow(p.id)
    const b = await reviewer.runNow(p.id)
    expect(b).toBe(a)
    await settle()
    finish(launcher.last, resultOutput([]))
    await settle()
  })

  it('previews the pre-check without storing anything', async () => {
    const p = await activeReview()
    const before = (await reviewer.list(100)).length
    const snap = await reviewer.dryRun(p.id)
    expect(snap).toMatchObject({ dashboardTitle: 'Checkout health', worthReviewing: true, reasons: ['first review of this pipeline'] })
    expect((await reviewer.list(100)).length).toBe(before)
    expect(launcher.launched).toHaveLength(0)
  })
})
