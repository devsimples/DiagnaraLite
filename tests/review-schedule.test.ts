import { describe, expect, it } from 'vitest'
import { dueAt, reviewWindow } from '../src/main/reviews/schedule'

const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)
const DAY = 86_400_000
const MONDAY_8 = '0 8 * * MON'

describe('dueAt', () => {
  it('is due when a scheduled time passed after the anchor', () => {
    expect(dueAt(MONDAY_8, local(2026, 11, 30, 9), local(2026, 11, 25))).toEqual(local(2026, 11, 30, 8))
  })

  it('is not due when the last scheduled time came before the anchor', () => {
    expect(dueAt(MONDAY_8, local(2026, 11, 30, 9), local(2026, 11, 30, 8, 30))).toBeUndefined()
  })

  it('runs a missed week once, at the latest scheduled time', () => {
    // App closed for two Mondays: one review, not two.
    expect(dueAt(MONDAY_8, local(2026, 12, 9, 10), local(2026, 11, 25))).toEqual(local(2026, 12, 7, 8))
  })
})

describe('reviewWindow', () => {
  const now = local(2026, 11, 30, 8)

  it('starts where the last finished review ended', () => {
    expect(reviewWindow({ now, lastEnd: local(2026, 11, 23, 8), initialMs: 7 * DAY, maxMs: 14 * DAY })).toEqual({
      from: local(2026, 11, 23, 8),
      to: now,
      reason: 'since the last review'
    })
  })

  it('uses the initial window on the first review', () => {
    expect(reviewWindow({ now, lastEnd: null, initialMs: 7 * DAY, maxMs: 14 * DAY })).toEqual({
      from: new Date(now.getTime() - 7 * DAY),
      to: now,
      reason: 'first review, 7 days'
    })
  })

  it('caps a window widened by missed reviews', () => {
    expect(reviewWindow({ now, lastEnd: local(2026, 10, 1), initialMs: 7 * DAY, maxMs: 14 * DAY })).toEqual({
      from: new Date(now.getTime() - 14 * DAY),
      to: now,
      reason: 'since the last review, capped at 14 days'
    })
  })
})
