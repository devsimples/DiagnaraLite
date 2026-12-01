import type { Preferences } from '@shared/preferences'
import type { SignatureSummary } from '@shared/signals'

export interface ErrorSoundDeps {
  /** Read on every tick, so a change in Settings applies at once. */
  preferences(): Preferences['errorSound']
  play(sound: string): void
  now(): number
  /** Pipelines that tick together play one sound, not one each. */
  minGapMs?: number
}

const DEFAULT_MIN_GAP_MS = 10_000

/**
 * Plays a sound when a tick finds an error Lite has never seen (a new signature), whatever the pipeline.
 * Known errors, regressions and ignored signatures stay quiet. No Electron imports (ADR 0001).
 */
export class ErrorSoundAlert {
  private lastPlayed = Number.NEGATIVE_INFINITY

  constructor(private readonly deps: ErrorSoundDeps) {}

  onTick(result: { created: SignatureSummary[]; regressions: SignatureSummary[] }): void {
    if (result.created.length === 0) return
    const prefs = this.deps.preferences()
    if (!prefs.enabled) return
    const now = this.deps.now()
    if (now - this.lastPlayed < (this.deps.minGapMs ?? DEFAULT_MIN_GAP_MS)) return
    this.lastPlayed = now
    this.deps.play(prefs.sound)
  }
}
