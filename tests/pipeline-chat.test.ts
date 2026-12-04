import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LogEvent } from '@shared/signals'
import type { LiteDatabase } from '../src/main/db/client'
import { pipelines as pipelinesTable, signatures, ticks } from '../src/main/db/schema'
import { PipelineService } from '../src/main/pipelines/service'
import { MemorySecretStore } from '../src/main/sources/datadog/oauth'
import type { PollParams } from '../src/main/sources/datadog/poll-script'
import { freshTestDatabase } from './helpers/test-db'

const dir = mkdtempSync(join(tmpdir(), 'lite-chat-'))
const catalogPath = join(dir, 'catalog.yaml')
writeFileSync(catalogPath, 'log_sources:\n  datadog-us1:\n    provider: datadog\n    site: US1\n')

const ev = (id: string, message: string, stack: string[] = []): LogEvent => ({
  id,
  ts: new Date(Date.now() - 60_000).toISOString(),
  service: 'svc',
  env: 'prod',
  status: 'error',
  errorKind: 'Boom',
  errorMessage: message,
  logger: null,
  traceId: null,
  stack
})

let db: LiteDatabase
let service: PipelineService
let secrets: MemorySecretStore
const polls: PollParams[] = []
let events: LogEvent[] = []

const yaml = (name: string, connection = 'datadog-us1') => `
version: 1
name: ${name}
source:
  connection: ${connection}
  query: "service:svc status:error"
`

beforeAll(async () => {
  db = await freshTestDatabase()
  secrets = new MemorySecretStore()
  await secrets.set('log-source:datadog-us1:api_key', 'k-api-SECRET-1234')
  await secrets.set('log-source:datadog-us1:app_key', 'k-app-SECRET-5678')
  service = new PipelineService({
    orm: db.orm,
    secrets,
    homeDir: dir,
    appRoot: dir,
    catalogPath,
    oauthCallbackPort: 0,
    openBrowser: () => {},
    createAdapter: () => ({
      poll: async (params) => {
        polls.push(params)
        return { events, truncated: false, warnings: ['slow index'] }
      },
      test: async () => ({ state: 'connected', detail: 'ok' })
    })
  })
})
afterAll(async () => {
  await service.stop()
  await db.close()
})

describe('pipeline tools of the general chat', () => {
  it('dry-runs a pipeline: groups the window by fingerprint, tells new from known, and writes nothing', async () => {
    const p = await service.createFromChat(yaml('dry-a'))
    await service.signatures.ingest(p.id, [{ fingerprint: 'unused', normalizedMessage: 'x', service: 'svc', env: 'prod', errorKind: 'Boom', events: [ev('k0', 'x')] }], { baseline: false })
    // A known signature: same fingerprint as the "known one" events below, ingested by a first dry run turned real.
    events = [ev('k1', 'known one')]
    await service.activate(p.id)
    await new Promise((r) => setTimeout(r, 200))
    const sigsBefore = (await db.orm.select().from(signatures)).length
    const ticksBefore = (await db.orm.select().from(ticks)).length
    const [cursorBefore] = await db.orm.select({ c: pipelinesTable.sourceCursor }).from(pipelinesTable)

    events = [ev('1', 'known one'), ev('2', 'brand new 7', ['at com.acme.A.run(A.java:1)']), ev('3', 'brand new 8', ['at com.acme.A.run(A.java:1)'])]
    polls.length = 0
    const r = await service.dryRun(p.id, 30 * 60_000)

    expect(polls).toHaveLength(1)
    expect(Date.parse(polls[0]!.to) - Date.parse(polls[0]!.from)).toBe(30 * 60_000)
    expect(r).toMatchObject({ pipelineId: p.id, connection: 'datadog-us1', eventsFetched: 3, truncated: false, warnings: ['slow index'], newSignatures: 1, knownSignatures: 1 })
    expect(r.samples[0]).toEqual({ service: 'svc', env: 'prod', errorKind: 'Boom', normalizedMessage: 'brand new <n>', occurrences: 2, stackFrames: 1, known: null })
    expect(r.samples[1]).toMatchObject({ normalizedMessage: 'known one', known: 'new' })

    expect((await db.orm.select().from(signatures)).length).toBe(sigsBefore)
    expect((await db.orm.select().from(ticks)).length).toBe(ticksBefore)
    const [cursorAfter] = await db.orm.select({ c: pipelinesTable.sourceCursor }).from(pipelinesTable)
    expect(cursorAfter).toEqual(cursorBefore)
  })

  it('keeps the last dry run for the review card, with the plain-language summary', async () => {
    const [p] = (await service.list()).filter((x) => x.name === 'dry-a')
    const review = await service.review(p!.id)
    expect(review.pipeline.name).toBe('dry-a')
    expect(review.lines[0]).toMatch(/^Reads logs from datadog-us1 \(Datadog US1, without Claude\)/)
    expect(review.problems).toEqual([])
    expect(review.dryRun).toMatchObject({ newSignatures: 1, knownSignatures: 1 })
  })

  it('refuses to create a pipeline whose log source does not exist, and saves nothing', async () => {
    await expect(service.createFromChat(yaml('dry-missing', 'nope'))).rejects.toThrow(/source\.connection: 'nope' is not a log source/)
    expect((await service.list()).some((x) => x.name === 'dry-missing')).toBe(false)
  })

  it('pauses an active pipeline before updating it from the chat', async () => {
    const [p] = (await service.list()).filter((x) => x.name === 'dry-a')
    expect(p!.status).toBe('active')
    const updated = await service.updateFromChat(p!.id, yaml('dry-a').replace('service:svc status:error', 'service:svc env:prod status:error'))
    expect(updated.status).toBe('paused')
    expect(updated.query).toBe('service:svc env:prod status:error')
  })

  it('renames a pipeline without pausing it, keeping the rest of the YAML', async () => {
    const created = await service.create(`# keep me${yaml('rename-me')}`)
    await db.orm.update(pipelinesTable).set({ status: 'active' }).where(eq(pipelinesTable.id, created.id))
    const renamed = await service.rename(created.id, 'renamed-pipeline')
    expect(renamed).toMatchObject({ id: created.id, name: 'renamed-pipeline', status: 'active' })
    expect(renamed.yaml).toBe(`# keep me${yaml('renamed-pipeline')}`)
    await service.remove(created.id)
  })

  it('moves the finding cards of a renamed pipeline to the new name, so reviews keep matching them', async () => {
    const created = await service.create(yaml('old-name'))
    const now = new Date()
    await db.orm.insert(signatures).values({ fingerprint: 'finding:old-name:slow-put', kind: 'finding', firstPipelineId: created.id, normalizedMessage: 'slow put', firstSeen: now, lastSeen: now })
    await service.rename(created.id, 'new-name')
    const [card] = await db.orm.select().from(signatures).where(eq(signatures.firstPipelineId, created.id))
    expect(card?.fingerprint).toBe('finding:new-name:slow-put')
    await service.remove(created.id)
  })

  it('refuses a name another pipeline already has', async () => {
    const taken = await service.create(yaml('taken-name'))
    const created = await service.create(yaml('taken-check'))
    await expect(service.rename(created.id, 'taken-name')).rejects.toThrow('a pipeline named taken-name already exists')
    await expect(service.create(yaml('taken-name'))).rejects.toThrow('a pipeline named taken-name already exists')
    await service.remove(created.id)
    await service.remove(taken.id)
  })

  it('gives the chat the catalog with the state of each log source and never a key', async () => {
    const c = await service.chatCatalog()
    expect(c.logSources).toEqual([expect.objectContaining({ name: 'datadog-us1', provider: 'datadog', where: 'US1', pipelines: ['dry-a'] })])
    expect(JSON.stringify(c)).not.toMatch(/SECRET/)
  })

  it('describes the YAML as a JSON Schema with an example that points to a log source', () => {
    const s = service.chatSchema()
    expect(JSON.stringify(s.jsonSchema)).toContain('"connection"')
    expect(s.example).toContain('connection: datadog-us1')
  })
})
