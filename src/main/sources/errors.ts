import type { LogSourceState } from '@shared/log-sources'

/** A log source failure the connection state understands. `retryAt` (epoch ms) is set for rate limits. */
export class SourceError extends Error {
  constructor(
    readonly state: LogSourceState,
    message: string,
    readonly retryAt?: number
  ) {
    super(message)
    this.name = 'SourceError'
  }
}

/** Replaces every key value in a message, so errors can be stored and shown (spec 002, D6). */
export function redact(text: string, secrets: (string | undefined)[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('***')
  }
  return out
}
