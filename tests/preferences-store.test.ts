import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PREFERENCES } from '@shared/preferences'
import { PreferencesStore } from '../src/main/preferences/store'

const file = () => join(mkdtempSync(join(tmpdir(), 'lite-prefs-')), 'preferences.json')

describe('PreferencesStore', () => {
  it('starts with the error sound on', () => {
    expect(new PreferencesStore(file()).get().errorSound.enabled).toBe(true)
    expect(DEFAULT_PREFERENCES.errorSound.enabled).toBe(true)
  })

  it('keeps a change across restarts', () => {
    const f = file()
    new PreferencesStore(f).update({ errorSound: { enabled: false, sound: 'Ping' } })
    expect(new PreferencesStore(f).get().errorSound).toEqual({ enabled: false, sound: 'Ping' })
  })

  it('merges a partial change with what is stored', () => {
    const f = file()
    const store = new PreferencesStore(f)
    store.update({ errorSound: { sound: 'Hero' } })
    store.update({ errorSound: { enabled: false } })
    expect(store.get().errorSound).toEqual({ enabled: false, sound: 'Hero' })
    expect(JSON.parse(readFileSync(f, 'utf8')).errorSound.sound).toBe('Hero')
  })

  it('falls back to the defaults when the file is broken', () => {
    const f = file()
    writeFileSync(f, '{ not json')
    expect(new PreferencesStore(f).get()).toEqual(DEFAULT_PREFERENCES)
  })

  it('starts with Claude Code as the AI provider, so existing installs keep working', () => {
    expect(new PreferencesStore(file()).get().ai).toEqual({ provider: 'claude-code', commands: {} })
  })

  it('keeps the AI provider and a command override across restarts', () => {
    const f = file()
    new PreferencesStore(f).update({ ai: { provider: 'copilot', commands: { copilot: '/opt/tools/copilot' } } })
    expect(new PreferencesStore(f).get().ai).toEqual({ provider: 'copilot', commands: { copilot: '/opt/tools/copilot' } })
  })

  it('reads a preferences file written before the AI provider existed', () => {
    const f = file()
    writeFileSync(f, JSON.stringify({ errorSound: { enabled: false, sound: 'Ping' } }))
    expect(new PreferencesStore(f).get()).toEqual({ errorSound: { enabled: false, sound: 'Ping' }, ai: { provider: 'claude-code', commands: {} } })
  })

  it('rejects a command that is not a program name or an absolute path', () => {
    const store = new PreferencesStore(file())
    expect(() => store.update({ ai: { commands: { 'claude-code': 'claude --dangerously-skip-permissions' } } })).toThrow(/^use a program name or an absolute path, without arguments$/)
    expect(store.get().ai.commands).toEqual({})
  })

  it('rejects a sound name that could escape the sounds folder', () => {
    const store = new PreferencesStore(file())
    expect(() => store.update({ errorSound: { sound: '../../etc/passwd' } })).toThrow()
  })
})
