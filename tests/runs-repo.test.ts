import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LiteDatabase } from '../src/main/db/client'
import { RunRepository } from '../src/main/runs/repo'
import { freshTestDatabase } from './helpers/test-db'

let db: LiteDatabase
let repo: RunRepository

beforeAll(async () => {
  db = await freshTestDatabase()
  repo = new RunRepository(db.orm)
})
afterAll(async () => db.close())

describe('RunRepository', () => {
  it('creates a run and lists it newest first', async () => {
    const a = randomUUID()
    const b = randomUUID()
    await repo.create({ id: a, name: 'a', kind: 'general_chat', cwd: '/tmp', status: 'queued' })
    await repo.create({ id: b, name: 'b', kind: 'general_chat', cwd: '/tmp', status: 'queued' })
    const list = await repo.list(10)
    expect(list.map((r) => r.id).slice(0, 2)).toEqual([b, a])
    expect(list[0]).toMatchObject({ name: 'b', status: 'queued', live: false, costUsd: null })
  })

  it('updates status and result facts', async () => {
    const id = randomUUID()
    await repo.create({ id, name: 'x', kind: 'investigation', cwd: '/tmp', status: 'running' })
    await repo.update(id, { status: 'completed', costUsd: 0.0123, turns: 3, sessionCreated: true, endedAt: new Date() })
    const run = await repo.get(id)
    expect(run).toMatchObject({ status: 'completed', costUsd: 0.0123, turns: 3 })
    expect(run?.endedAt).not.toBeNull()
    expect(await repo.isSessionCreated(id)).toBe(true)
  })

  it('appends events with increasing seq and reads them back in order', async () => {
    const id = randomUUID()
    await repo.create({ id, name: 'e', kind: 'general_chat', cwd: '/tmp', status: 'running' })
    expect(await repo.nextSeq(id)).toBe(1)
    await repo.appendEvent(id, 1, { type: 'system', subtype: 'init' })
    await repo.appendEvent(id, 2, { type: 'assistant', message: { content: [] } })
    expect(await repo.nextSeq(id)).toBe(3)
    const events = await repo.events(id)
    expect(events.map((e) => [e.seq, e.type])).toEqual([[1, 'system'], [2, 'assistant']])
    expect(await repo.events(id, 1)).toHaveLength(1)
  })

  it('records the AI provider a run started with, and none while it waits in the queue', async () => {
    const queued = randomUUID()
    const chat = randomUUID()
    await repo.create({ id: queued, name: 'q', kind: 'investigation', cwd: '/tmp', status: 'queued' })
    await repo.create({ id: chat, name: 'c', kind: 'general_chat', cwd: '/tmp', status: 'running', provider: 'claude-code' })
    expect((await repo.get(queued))?.provider).toBeNull()
    expect((await repo.get(chat))?.provider).toBe('claude-code')
    await repo.update(queued, { status: 'running', provider: 'copilot' })
    expect((await repo.get(queued))?.provider).toBe('copilot')
  })

  it('marks runs left running by a previous app session as interrupted', async () => {
    const id = randomUUID()
    await repo.create({ id, name: 'r', kind: 'general_chat', cwd: '/tmp', status: 'running' })
    const count = await repo.interruptOrphans()
    expect(count).toBeGreaterThanOrEqual(1)
    expect((await repo.get(id))?.status).toBe('interrupted')
  })
})
