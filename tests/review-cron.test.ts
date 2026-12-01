import { describe, expect, it } from 'vitest'
import { cronProblem, parseCron } from '../src/main/reviews/cron'

/** Local time, the way schedules are read. */
const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)

describe('parseCron', () => {
  it('finds the last Monday 08:00 at or before a date', () => {
    const cron = parseCron('0 8 * * MON')
    // 2026-11-30 is a Monday.
    expect(cron.previous(local(2026, 11, 30, 8, 0))).toEqual(local(2026, 11, 30, 8, 0))
    expect(cron.previous(local(2026, 11, 30, 7, 59))).toEqual(local(2026, 11, 23, 8, 0))
    expect(cron.previous(local(2026, 12, 3, 12, 0))).toEqual(local(2026, 11, 30, 8, 0))
  })

  it('finds the next scheduled minute strictly after a date', () => {
    const cron = parseCron('0 8 * * MON')
    expect(cron.next(local(2026, 11, 30, 8, 0))).toEqual(local(2026, 12, 7, 8, 0))
    expect(cron.next(local(2026, 11, 29, 23, 0))).toEqual(local(2026, 11, 30, 8, 0))
  })

  it('supports steps, ranges, lists and names', () => {
    const cron = parseCron('*/15 9-17 * JAN,dec 1-5')
    expect(cron.matches(local(2026, 12, 1, 9, 45))).toBe(true)
    expect(cron.matches(local(2026, 12, 1, 9, 50))).toBe(false)
    expect(cron.matches(local(2026, 12, 6, 9, 45))).toBe(false) // Sunday
    expect(cron.matches(local(2026, 11, 3, 9, 45))).toBe(false) // November
  })

  it('treats 7 as Sunday', () => {
    expect(parseCron('0 0 * * 7').matches(local(2026, 12, 6))).toBe(true)
  })

  it('matches either day field when both are restricted', () => {
    const cron = parseCron('0 0 1 * MON')
    expect(cron.matches(local(2026, 12, 1))).toBe(true) // the 1st, a Tuesday
    expect(cron.matches(local(2026, 12, 7))).toBe(true) // a Monday
    expect(cron.matches(local(2026, 12, 8))).toBe(false)
  })

  it('explains what is wrong', () => {
    expect(cronProblem('0 8 * *')).toMatch(/five fields/)
    expect(cronProblem('61 8 * * *')).toMatch(/minute: 61 is outside 0-59/)
    expect(cronProblem('0 8 * * FUNDAY')).toMatch(/day of week/)
    expect(cronProblem('0 9-8 * * *')).toMatch(/backwards/)
    expect(cronProblem('*/0 * * * *')).toMatch(/step/)
    expect(cronProblem('0 8 * * MON')).toBeUndefined()
  })
})
