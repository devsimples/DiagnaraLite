import type { AiProviderId } from './ai-provider'

/** Engineer choices kept on this machine, outside the database, so they work before Docker is up. */
export interface Preferences {
  errorSound: {
    /** Play a sound when a pipeline finds an error Lite has never seen. */
    enabled: boolean
    /** A macOS system sound, from /System/Library/Sounds, without the extension. */
    sound: string
  }
  /** Settings > AI provider (story 003). */
  ai: {
    /** The one provider Lite runs chats and investigations with. Runs of the other one are read-only. */
    provider: AiProviderId
    /** Program name or absolute path, when it is not the default name on PATH. */
    commands: Partial<Record<AiProviderId, string>>
  }
}

export type PreferencesPatch = { errorSound?: Partial<Preferences['errorSound']>; ai?: Partial<Preferences['ai']> }

export const DEFAULT_PREFERENCES: Preferences = {
  errorSound: { enabled: true, sound: 'Glass' },
  // Claude Code, not the first one installed: installing Copilot must not change the AI of an existing setup.
  ai: { provider: 'claude-code', commands: {} }
}
