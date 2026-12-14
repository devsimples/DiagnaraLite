import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LogSourceEntry } from '@shared/log-sources'
import type { LiteDatabase } from '../src/main/db/client'
import { PipelineService } from '../src/main/pipelines/service'
import { MemorySecretStore } from '../src/main/sources/datadog/oauth'
import { RunRepository } from '../src/main/runs/repo'
import type { PollResult } from '../src/main/sources/datadog/poll-script'
import { SourceError } from '../src/main/sources/errors'
import type { SourceAdapter } from '../src/main/sources/registry'
import { freshTestDatabase } from './helpers/test-db'

const dir = mkdtempSync(join(tmpdir(), 'lite-svc-'))
const catalogPath = join(dir, 'catalog.yaml')
writeFileSync(catalogPath, 'log_sources:\n  datadog-prod:\n    provider: datadog\n    site: US1\n')

let db: LiteDatabase
let service: PipelineService
let secrets: MemorySecretStore
let polls: number
let nextPoll: () => Promise<PollResult>

const yaml = (name: string, connection: string) => `
version: 1
name: ${name}
source:
  connection: ${connection}
  query: "service:svc status:error"
`

beforeAll(async () => {
  db = await freshTestDatabase()
})
afterAll(async () => {
  await service?.stop()
  await db.close()
})
beforeEach(async () => {
  secrets = new MemorySecretStore()
  await secrets.set('log-source:datadog-prod:api_key', 'k-api-1234')
  await secrets.set('log-source:datadog-prod:app_key', 'k-app-5678')
  polls = 0
  nextPoll = async () => ({
    events: [{ id: `e${polls}`, ts: '2026-11-18T10:01:00.000Z', service: 'svc', env: 'prod', status: 'error', errorKind: 'Boom', errorMessage: 'boom', logger: null, traceId: null, stack: [] }],
    truncated: false,
    warnings: []
  })
  service = new PipelineService({
    orm: db.orm,
    secrets,
    homeDir: dir,
    appRoot: dir,
    catalogPath,
    oauthCallbackPort: 0,
    openBrowser: () => {},
    createAdapter: (_entry: LogSourceEntry): SourceAdapter => ({
      poll: async () => {
        polls++
        return nextPoll()
      },
      test: async () => ({ state: 'connected', detail: 'ok' })
    })
  })
})

describe('PipelineService with log sources', () => {
  it('reports a connection missing from the catalog when validating', () => {
    expect(service.validate(yaml('v-a', 'nope')).errors).toEqual([{ path: 'source.connection', message: expect.stringMatching(/'nope' is not a log source/) }])
    expect(service.validate(yaml('v-b', 'datadog-prod'))).toEqual({ ok: true, errors: [] })
  })

  it('refuses to activate a pipeline whose log source does not exist', async () => {
    const p = await service.create(yaml('act-missing', 'nope'))
    await expect(service.activate(p.id)).rejects.toThrow(/'nope' is not a log source/)
    expect((await service.repo.get(p.id))?.status).toBe('draft')
  })

  it('reads logs through a catalog log source and creates signatures, without any MCP server configured', async () => {
    const p = await service.create(yaml('rest-a', 'datadog-prod'))
    await service.activate(p.id)
    await vi.waitFor(async () => expect((await service.ticks(p.id))[0]?.finishedAt).toBeTruthy())
    expect(polls).toBe(1)
    const sigs = await service.listSignatures()
    expect(sigs.some((s) => s.normalizedMessage === 'boom')).toBe(true)
  })

  it('skips the ticks of a log source whose key was refused, until it is tested again', async () => {
    const p = await service.create(yaml('refused-a', 'datadog-prod'))
    nextPoll = async () => {
      throw new SourceError('invalid_keys', 'Datadog refused the keys.')
    }
    await service.activate(p.id)
    await vi.waitFor(async () => expect((await service.ticks(p.id))[0]?.error).toMatch(/refused/))
    const ticksAfterFirst = (await service.ticks(p.id)).length
    expect(ticksAfterFirst).toBe(1)
    await service.runNow(p.id)
    await new Promise((r) => setTimeout(r, 100))
    expect(polls).toBe(1)
    expect((await service.ticks(p.id)).length).toBe(ticksAfterFirst)

    await service.logSources.test('datadog-prod')
    nextPoll = async () => ({ events: [], truncated: false, warnings: [] })
    await service.runNow(p.id)
    await vi.waitFor(() => expect(polls).toBe(2))
  })

  it('lists log sources with the pipelines that use them', async () => {
    const views = await service.logSourceViews()
    expect(views.find((v) => v.name === 'datadog-prod')?.pipelines).toEqual(expect.arrayContaining(['rest-a', 'refused-a']))
  })

  it('lists a log pipeline as running only while its poll is in flight', async () => {
    const p = await service.create(yaml('running-a', 'datadog-prod'))
    let release: (r: PollResult) => void = () => {}
    nextPoll = () => new Promise<PollResult>((resolve) => (release = resolve))
    await service.activate(p.id)
    await vi.waitFor(() => expect(polls).toBe(1))
    expect((await service.list()).find((x) => x.id === p.id)?.running).toBe(true)

    release({ events: [], truncated: false, warnings: [] })
    await vi.waitFor(async () => expect((await service.list()).find((x) => x.id === p.id)?.running).toBe(false))
  })

  it('counts the investigations of a pipeline that are still open', async () => {
    const p = await service.create(yaml('open-runs-a', 'datadog-prod'))
    const runs = new RunRepository(db.orm)
    const run = (status: 'queued' | 'running' | 'waiting_human' | 'completed' | 'failed') =>
      runs.create({ id: crypto.randomUUID(), name: `run ${status}`, kind: 'investigation', cwd: dir, status, pipelineId: p.id })
    for (const status of ['queued', 'running', 'waiting_human', 'completed', 'failed'] as const) await run(status)

    expect((await service.list()).find((x) => x.id === p.id)?.openRuns).toBe(3)
  })
})
