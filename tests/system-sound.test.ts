import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listSystemSounds, soundFile } from '../src/main/notify/system-sound'

function soundsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lite-sounds-'))
  for (const f of ['Ping.aiff', 'Glass.aiff', 'readme.txt']) writeFileSync(join(dir, f), '')
  return dir
}

describe('system sounds', () => {
  it('lists the .aiff sounds by name, sorted', () => {
    expect(listSystemSounds(soundsDir(), 'darwin')).toEqual(['Glass', 'Ping'])
  })

  it('lists nothing when the folder does not exist', () => {
    expect(listSystemSounds(join(tmpdir(), 'no-such-lite-folder'), 'darwin')).toEqual([])
  })

  it('resolves only sounds that exist in the folder', () => {
    const dir = soundsDir()
    expect(soundFile('Ping', dir, 'darwin')).toBe(join(dir, 'Ping.aiff'))
    expect(soundFile('Nope', dir, 'darwin')).toBeUndefined()
    expect(soundFile('../Ping', dir, 'darwin')).toBeUndefined()
  })
})

describe('system sounds outside macOS', () => {
  it('lists none and plays nothing quietly, since only macOS ships them', async () => {
    const { playSystemSound } = await import('../src/main/notify/system-sound')
    expect(listSystemSounds(soundsDir(), 'linux')).toEqual([])
    const errors: Error[] = []
    playSystemSound('Ping', (e) => errors.push(e), 'win32')
    expect(errors).toEqual([])
  })
})
