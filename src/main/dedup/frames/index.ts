import { genericRules } from './generic'
import { jvmRules } from './jvm'
import { nodeRules } from './node'
import type { FrameRules, Runtime } from './types'

export type { FrameRules, Runtime } from './types'

/**
 * Rules tried in order for each frame; the first that matches wins. To support a new runtime, add a file with its
 * FrameRules and put it before the generic rules.
 */
const RUNTIMES: FrameRules[] = [jvmRules, nodeRules, genericRules]

/** Frames already normalized still match their runtime, so normalizing twice changes nothing. */
function rulesFor(frame: string): FrameRules {
  return RUNTIMES.find((r) => r.matches(frame)) ?? genericRules
}

export function runtimeOf(frame: string): Runtime {
  return rulesFor(frame).runtime
}

export function normalizeFrame(frame: string): string {
  return rulesFor(frame).normalize(frame)
}

/**
 * Up to `count` frames for the fingerprint: application code first, skipping generated proxies.
 * When nothing looks like application code, the first frames are used, so the stack still counts.
 */
export function pickFrames(stack: string[], count: number): string[] {
  if (count <= 0) return []
  const frames = stack
    .map((raw) => {
      const rules = rulesFor(raw)
      return { text: rules.normalize(raw), generated: rules.isGenerated(raw), framework: rules.isFramework(raw) }
    })
    .filter((f) => f.text)
  const real = frames.filter((f) => !f.generated)
  const app = real.filter((f) => !f.framework)
  const chosen = app.length > 0 ? app : real.length > 0 ? real : frames
  return chosen.slice(0, count).map((f) => f.text)
}
