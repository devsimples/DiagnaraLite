import { describe, expect, it } from 'vitest'
import { Scheduler } from '../src/main/pipelines/scheduler'

function setup(active: { id: string; intervalMs: number }[]) {
  let now = new Date('2026-11-18T10:00:00Z').getTime()
  const runs: string[] = []
  const gates = new Map<string, () => void>()
  const scheduler = new Scheduler(
    {
      now: () => new Date(now),
      listActive: async () => active,
      runTick: (id) => {
        runs.push(id)
        return new Promise<void>((resolve) => gates.set(id, resolve))
      }
    },
    { wakeSettleMs: 120_000 }
  )
  return {
    scheduler,
    runs,
    advance: (ms: number) => {
      now += ms
    },
    finish: async (id: string) => {
      gates.get(id)?.()
      await new Promise((r) => setTimeout(r, 0))
    }
  }
}

describe('Scheduler', () => {
  it('runs every active pipeline on the first check', async () => {
    const t = setup([{ id: 'a', intervalMs: 120_000 }, { id: 'b', intervalMs: 60_000 }])
    await t.scheduler.check()
    expect(t.runs).toEqual(['a', 'b'])
  })

  it('runs a pipeline again only after its interval', async () => {
    const t = setup([{ id: 'a', intervalMs: 120_000 }])
    await t.scheduler.check()
    await t.finish('a')
    t.advance(60_000)
    await t.scheduler.check()
    expect(t.runs).toEqual(['a'])
    t.advance(60_000)
    await t.scheduler.check()
    expect(t.runs).toEqual(['a', 'a'])
  })

  it('never runs two ticks of the same pipeline at once', async () => {
    const t = setup([{ id: 'a', intervalMs: 30_000 }])
    await t.scheduler.check()
    t.advance(300_000)
    await t.scheduler.check()
    expect(t.runs).toEqual(['a'])
  })

  it('waits after the machine wakes up', async () => {
    const t = setup([{ id: 'a', intervalMs: 30_000 }])
    t.scheduler.notifyWake()
    await t.scheduler.check()
    expect(t.runs).toEqual([])
    t.advance(120_000)
    await t.scheduler.check()
    expect(t.runs).toEqual(['a'])
  })

  it('reports when each pipeline runs next', async () => {
    const t = setup([{ id: 'a', intervalMs: 120_000 }])
    expect(t.scheduler.nextRunAt('a', 120_000)).toBe('2026-11-18T10:00:00.000Z')
    await t.scheduler.check()
    expect(t.scheduler.nextRunAt('a', 120_000)).toBe('2026-11-18T10:02:00.000Z')
  })

  it('runs a pipeline on demand even before its interval', async () => {
    const t = setup([{ id: 'a', intervalMs: 120_000 }])
    await t.scheduler.check()
    await t.finish('a')
    await t.scheduler.runNow('a')
    expect(t.runs).toEqual(['a', 'a'])
  })

  it('reports a failed check instead of rejecting, for example while the database is down', async () => {
    const errors: unknown[] = []
    const scheduler = new Scheduler({
      now: () => new Date('2026-11-18T10:00:00Z'),
      listActive: async () => Promise.reject(new Error('connection refused')),
      runTick: async () => undefined,
      onError: (error) => errors.push(error)
    })
    await expect(scheduler.check()).resolves.toBeUndefined()
    expect(errors).toEqual([new Error('connection refused')])
  })
})
