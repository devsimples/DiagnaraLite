import { describe, expect, it } from 'vitest'
import type { SignatureSummary } from '@shared/signals'
import { ErrorSoundAlert } from '../src/main/notify/error-sound'

const sig = (id: string) => ({ id }) as SignatureSummary

function setup(prefs = { enabled: true, sound: 'Glass' }) {
  let now = 0
  const played: string[] = []
  const alert = new ErrorSoundAlert({ preferences: () => prefs, play: (s) => played.push(s), now: () => now, minGapMs: 10_000 })
  return {
    alert,
    played,
    prefs,
    advance: (ms: number) => {
      now += ms
    }
  }
}

describe('ErrorSoundAlert', () => {
  it('plays the chosen sound once when a tick brings new errors', () => {
    const t = setup()
    t.alert.onTick({ created: [sig('a'), sig('b'), sig('c')], regressions: [] })
    expect(t.played).toEqual(['Glass'])
  })

  it('stays quiet when the tick brings no new error', () => {
    const t = setup()
    t.alert.onTick({ created: [], regressions: [sig('a')] })
    expect(t.played).toEqual([])
  })

  it('stays quiet when the sound is turned off in Settings', () => {
    const t = setup({ enabled: false, sound: 'Glass' })
    t.alert.onTick({ created: [sig('a')], regressions: [] })
    expect(t.played).toEqual([])
  })

  it('reads the preferences on every tick, so a change in Settings applies at once', () => {
    const t = setup()
    t.prefs.sound = 'Ping'
    t.alert.onTick({ created: [sig('a')], regressions: [] })
    expect(t.played).toEqual(['Ping'])
  })

  it('plays at most once within the gap, even when several pipelines tick together', () => {
    const t = setup()
    t.alert.onTick({ created: [sig('a')], regressions: [] })
    t.advance(3_000)
    t.alert.onTick({ created: [sig('b')], regressions: [] })
    expect(t.played).toHaveLength(1)
    t.advance(7_000)
    t.alert.onTick({ created: [sig('c')], regressions: [] })
    expect(t.played).toHaveLength(2)
  })

  it('does not start the gap while muted', () => {
    const t = setup({ enabled: false, sound: 'Glass' })
    t.alert.onTick({ created: [sig('a')], regressions: [] })
    t.prefs.enabled = true
    t.alert.onTick({ created: [sig('b')], regressions: [] })
    expect(t.played).toEqual(['Glass'])
  })
})
