import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** `model` from a Claude Code settings.json, or null when it is missing or the file is not valid JSON. */
export function defaultModelFromSettings(text: string): string | null {
  try {
    const model = (JSON.parse(text) as { model?: unknown } | null)?.model
    return typeof model === 'string' && model ? model : null
  } catch {
    return null
  }
}

/**
 * Model new sessions get when the Lite passes no `--model`, as set in the engineer's user settings.
 * Only a hint for the UI: project settings or ANTHROPIC_MODEL can still change it, and the session's init event has the real one.
 */
export async function readDefaultModel(env: NodeJS.ProcessEnv, homeDir: string): Promise<string | null> {
  const dir = env.CLAUDE_CONFIG_DIR || join(homeDir, '.claude')
  try {
    return defaultModelFromSettings(await readFile(join(dir, 'settings.json'), 'utf8'))
  } catch {
    return null
  }
}
