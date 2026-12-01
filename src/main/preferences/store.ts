import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { AI_PROVIDERS, isValidProviderCommand } from '@shared/ai-provider'
import { DEFAULT_PREFERENCES, type Preferences, type PreferencesPatch } from '@shared/preferences'

/** A file name inside the sounds folder, never a path. */
const soundName = z.string().regex(/^[A-Za-z0-9 _-]{1,64}$/, 'not a sound name')
const command = z.string().refine(isValidProviderCommand, 'use a program name or an absolute path, without arguments')

const schema = z.object({
  errorSound: z.object({ enabled: z.boolean(), sound: soundName }),
  ai: z.object({
    provider: z.enum(AI_PROVIDERS),
    commands: z.partialRecord(z.enum(AI_PROVIDERS), command)
  })
})

const merge = (base: Preferences, patch: PreferencesPatch): Preferences => ({
  ...base,
  errorSound: { ...base.errorSound, ...patch.errorSound },
  ai: { ...base.ai, ...patch.ai }
})

/** Preferences in one JSON file in the Electron userData folder. A missing or broken file means the defaults. */
export class PreferencesStore {
  private current: Preferences

  constructor(private readonly file: string) {
    this.current = this.read()
  }

  get(): Preferences {
    return this.current
  }

  update(patch: PreferencesPatch): Preferences {
    const parsed = schema.safeParse(merge(this.current, patch))
    // The message reaches Settings as is, so it is the rule that failed, not Zod's report.
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join('; '))
    const next = parsed.data as Preferences
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(next, null, 2))
    this.current = next
    return next
  }

  private read(): Preferences {
    if (!existsSync(this.file)) return DEFAULT_PREFERENCES
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Preferences>
      return schema.parse(merge(DEFAULT_PREFERENCES, raw)) as Preferences
    } catch {
      return DEFAULT_PREFERENCES
    }
  }
}
