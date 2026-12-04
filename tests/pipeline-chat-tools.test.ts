import { describe, expect, it } from 'vitest'
import type { RunKind } from '@shared/runs'
import { PipelineChatTools, type PipelineChatService } from '../src/main/pipelines/chat-tools'

const summary = { id: 'p1', name: 'aaa-errors', status: 'draft' as const }
const fleet = [
  summary,
  { id: 'a1', name: 'orders-errors', status: 'active' },
  { id: 'a2', name: 'checkout-weekly', status: 'active' },
  { id: 's1', name: 'billing-errors', status: 'paused' },
  { id: 's2', name: 'broken-source', status: 'paused' },
  { id: 'e1', name: 'failing-poll', status: 'error' }
]
const calls: unknown[][] = []
const service: PipelineChatService = {
  chatCatalog: async () => ({ logSources: [] }) as never,
  chatSchema: () => ({ jsonSchema: {}, example: 'x' }),
  validate: (yaml) => (yaml.includes('bad') ? { ok: false, errors: [{ path: 'source.connection', message: 'nope' }] } : { ok: true, errors: [] }),
  createFromChat: async (yaml) => {
    calls.push(['create', yaml])
    return summary as never
  },
  updateFromChat: async (id, yaml) => {
    calls.push(['update', id, yaml])
    return { ...summary, status: 'paused' } as never
  },
  review: async () => ({ pipeline: summary, lines: ['Reads logs from datadog-us1'], problems: [], dryRun: null }) as never,
  list: async () => fleet as never,
  dryRun: async (id, lookbackMs) => {
    calls.push(['dryRun', id, lookbackMs])
    return { newSignatures: 2 } as never
  },
  runNow: async (id) => {
    calls.push(['runNow', id])
  },
  isActive: async () => true,
  pause: async (id) => {
    calls.push(['pause', id])
  },
  activate: async (id) => {
    if (id === 's2') throw new Error("source.connection: 'gone' is not a log source")
    calls.push(['activate', id])
  },
  kindOf: async (id) => (id.startsWith('r') ? 'review' : 'log'),
  reviewDryRun: async (id) => {
    calls.push(['reviewDryRun', id])
    return { worthReviewing: true } as never
  }
}

const kinds: Record<string, RunKind> = { chat: 'general_chat', inv: 'investigation', rev: 'review' }
const tools = new PipelineChatTools({ service: () => service, runKind: async (id) => (id ? kinds[id] : undefined) })

describe('PipelineChatTools', () => {
  it('creates a draft from the general chat and tells Claude the engineer reviews it in the card', async () => {
    const r = await tools.create('chat', 'yaml-ok')
    expect(calls.at(-1)).toEqual(['create', 'yaml-ok'])
    expect(r).toMatchObject({ id: 'p1', status: 'draft', summary: ['Reads logs from datadog-us1'], problems: [] })
    expect(r.next).toMatch(/review card/)
  })

  it('refuses every pipeline tool in an investigation session', async () => {
    await expect(tools.create('inv', 'yaml-ok')).rejects.toThrow(/only in the general chat/)
    await expect(tools.catalog('inv')).rejects.toThrow(/only in the general chat/)
    await expect(tools.dryRun('inv', 'p1')).rejects.toThrow(/only in the general chat/)
  })

  it('refuses unknown sessions too', async () => {
    await expect(tools.list('who-is-this')).rejects.toThrow(/only in the general chat/)
  })

  it('reads the dry run window as a duration, up to one day', async () => {
    await tools.dryRun('chat', 'p1', '30m')
    expect(calls.at(-1)).toEqual(['dryRun', 'p1', 1_800_000])
    await tools.dryRun('chat', 'p1')
    expect(calls.at(-1)).toEqual(['dryRun', 'p1', undefined])
    await expect(tools.dryRun('chat', 'p1', '3d')).rejects.toThrow(/at most 24h/)
    await expect(tools.dryRun('chat', 'p1', 'soon')).rejects.toThrow(/like 30m/)
  })

  it('validates without saving and only runs active pipelines now', async () => {
    expect(await tools.validate('chat', 'bad')).toEqual({ ok: false, errors: [{ path: 'source.connection', message: 'nope' }] })
    await tools.runNow('chat', 'p1')
    expect(calls.at(-1)).toEqual(['runNow', 'p1'])
  })

  it('dry-runs a review pipeline as its pre-check, which takes no lookback', async () => {
    expect(await tools.dryRun('chat', 'r1')).toEqual({ worthReviewing: true })
    expect(calls.at(-1)).toEqual(['reviewDryRun', 'r1'])
    await expect(tools.dryRun('chat', 'r1', '30m')).rejects.toThrow(/review pipeline/)
  })

  it('refuses pipeline tools inside a review session too', async () => {
    await expect(tools.list('rev')).rejects.toThrow(/only in the general chat/)
  })

  it('pauses active pipelines and reports the others as skipped, with the reason', async () => {
    calls.length = 0
    const r = await tools.pause('chat', ['a1', 'a2', 's1', 'p1', 'e1', 'nope'])
    expect(calls).toEqual([
      ['pause', 'a1'],
      ['pause', 'a2']
    ])
    expect(r.paused).toEqual([
      { id: 'a1', name: 'orders-errors' },
      { id: 'a2', name: 'checkout-weekly' }
    ])
    expect(r.skipped).toEqual([
      { id: 's1', name: 'billing-errors', reason: 'already paused' },
      { id: 'p1', name: 'aaa-errors', reason: 'draft: never activated, nothing to pause' },
      { id: 'e1', name: 'failing-poll', reason: 'not running (error): nothing to pause' },
      { id: 'nope', reason: 'pipeline not found' }
    ])
  })

  it('starts paused and failed pipelines, but never a draft: drafts are activated in the review card', async () => {
    calls.length = 0
    const r = await tools.start('chat', ['s1', 'e1', 'a1', 'p1', 's2'])
    expect(calls).toEqual([
      ['activate', 's1'],
      ['activate', 'e1']
    ])
    expect(r.started).toEqual([
      { id: 's1', name: 'billing-errors' },
      { id: 'e1', name: 'failing-poll' }
    ])
    expect(r.skipped).toEqual([
      { id: 'a1', name: 'orders-errors', reason: 'already active' },
      { id: 'p1', name: 'aaa-errors', reason: 'draft: the engineer activates it in the review card' },
      { id: 's2', name: 'broken-source', reason: "source.connection: 'gone' is not a log source" }
    ])
  })

  it('refuses pause and start outside the general chat', async () => {
    await expect(tools.pause('inv', ['a1'])).rejects.toThrow(/only in the general chat/)
    await expect(tools.start('rev', ['s1'])).rejects.toThrow(/only in the general chat/)
  })
})
