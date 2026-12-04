import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export const SYSTEM_SOUNDS_DIR = '/System/Library/Sounds'

/** Names of the macOS system sounds, without the extension. Other systems have none yet, so the alert stays silent there. */
export function listSystemSounds(dir = SYSTEM_SOUNDS_DIR, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'darwin') return []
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
export function soundFile(name: string, dir = SYSTEM_SOUNDS_DIR, platform: NodeJS.Platform = process.platform): string | undefined {
  return listSystemSounds(dir, platform).includes(name) ? join(dir, `${name}.aiff`) : undefined
}

/**
 * Plays with `afplay` from the main process, so it works with the window hidden and needs no notification permission.
 * It does not follow the macOS Focus mode; the switch in Settings is the way to silence it.
 */
export function playSystemSound(name: string, onError: (error: Error) => void = () => undefined, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'darwin') return
  const file = soundFile(name)
  if (!file) {
    onError(new Error(`unknown system sound: ${name}`))
    return
  }
  execFile('afplay', [file], (error) => {
    if (error) onError(error)
  })
}
