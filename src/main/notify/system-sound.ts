import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export const SYSTEM_SOUNDS_DIR = '/System/Library/Sounds'

/** Names of the macOS system sounds, without the extension. */
export function listSystemSounds(dir = SYSTEM_SOUNDS_DIR): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.aiff'))
      .map((f) => f.slice(0, -'.aiff'.length))
      .sort()
  } catch {
    return []
  }
}

/** The file for a sound name, only when the name is one of the listed sounds. */
export function soundFile(name: string, dir = SYSTEM_SOUNDS_DIR): string | undefined {
  return listSystemSounds(dir).includes(name) ? join(dir, `${name}.aiff`) : undefined
}

/**
 * Plays with `afplay` from the main process, so it works with the window hidden and needs no notification permission.
 * It does not follow the macOS Focus mode; the switch in Settings is the way to silence it.
 */
export function playSystemSound(name: string, onError: (error: Error) => void = () => undefined): void {
  const file = soundFile(name)
  if (!file) {
    onError(new Error(`unknown system sound: ${name}`))
    return
  }
  execFile('afplay', [file], (error) => {
    if (error) onError(error)
  })
}
