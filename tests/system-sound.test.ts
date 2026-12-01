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
    expect(listSystemSounds(soundsDir())).toEqual(['Glass', 'Ping'])
  })

  it('lists nothing when the folder does not exist', () => {
    expect(listSystemSounds(join(tmpdir(), 'no-such-lite-folder'))).toEqual([])
  })

  it('resolves only sounds that exist in the folder', () => {
    const dir = soundsDir()
    expect(soundFile('Ping', dir)).toBe(join(dir, 'Ping.aiff'))
    expect(soundFile('Nope', dir)).toBeUndefined()
    expect(soundFile('../Ping', dir)).toBeUndefined()
  })
})
