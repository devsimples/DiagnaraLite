export type Runtime = 'jvm' | 'node' | 'generic'

/**
 * How to read stack frames of one runtime. Fingerprints use the normalized frames, so a rule that leaves a
 * random or per-deploy part behind makes the same error look new (ADR 0004).
 */
export interface FrameRules {
  runtime: Runtime
  /** True when the raw frame was written by this runtime. */
  matches(frame: string): boolean
  /** Removes line numbers, generated names, build hashes and other parts that change between runs. Idempotent. */
  normalize(frame: string): string
  /** Library or runtime code, which says less about the error than the application code calling it. */
  isFramework(frame: string): boolean
  /** Code generated at run time, such as proxies. Skipped: the real code is the next frame. */
  isGenerated(frame: string): boolean
}

/** Drops a trailing `:line` or `:line:column`, with or without the closing parenthesis. */
export function dropLineNumbers(frame: string): string {
  return frame.trim().replace(/:\d+(?::\d+)?(?=\)?$)/, '')
}
