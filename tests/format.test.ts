import { describe, expect, it } from 'vitest'
import { compactNumber, dateTime, modelLabel, relativeTime } from '../src/renderer/src/components/format'

const now = new Date('2026-11-18T10:00:00Z').getTime()

describe('relativeTime', () => {
  it('describes past and future times with the largest unit', () => {
    expect(relativeTime('2026-11-18T09:58:30Z', now)).toBe('1m ago')
    expect(relativeTime('2026-11-18T07:00:00Z', now)).toBe('3h ago')
    expect(relativeTime('2026-11-18T10:02:00Z', now)).toBe('in 2m')
    expect(relativeTime('2026-11-18T10:00:00Z', now)).toBe('now')
    expect(relativeTime(null, now)).toBe('never')
  })
})

describe('compactNumber', () => {
  it('shortens large counts', () => {
    expect(compactNumber(950)).toBe('950')
    expect(compactNumber(1234)).toBe('1.2k')
    expect(compactNumber(48213)).toBe('48k')
    expect(compactNumber(2_500_000)).toBe('2.5M')
  })
})

describe('modelLabel', () => {
  it('turns a Claude model id into family and version', () => {
    expect(modelLabel('claude-sonnet-5-5')).toBe('Sonnet 5.5')
  })
})

describe('modelLabel with other ids', () => {
  it('drops the date suffix and keeps ids it does not recognize', () => {
    expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
    expect(modelLabel('claude-opus-5')).toBe('Opus 5')
    expect(modelLabel('gpt-5.1')).toBe('gpt-5.1')
  })
})

describe('dateTime', () => {
  it('shows the local date and time to the minute', () => {
    expect(dateTime(new Date(2026, 11, 9, 14, 7, 59).toISOString())).toBe('2026-12-09 14:07')
    expect(dateTime(new Date(2026, 0, 2, 3, 4).toISOString())).toBe('2026-01-02 03:04')
  })

  it('says never without a time', () => {
    expect(dateTime(null)).toBe('never')
  })
})
