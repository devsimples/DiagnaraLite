import { createHash } from 'node:crypto'
import type { LogEvent } from '@shared/signals'
import { pickFrames } from './frames'

const MAX_MESSAGE = 500

// Order matters: timestamps and UUIDs contain digits and hex that later rules would split.
const RULES: [RegExp, string][] = [
  [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<ts>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>'],
  // Request ids, session ids and base64 values: 16+ characters mixing letters and digits.
  [/(?<![\w<])(?=[A-Za-z0-9_+/-]*\d)(?=[A-Za-z0-9_+/-]*[A-Za-z])[A-Za-z0-9_+/-]{16,}={0,2}/g, '<token>'],
  [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<ip>'],
  [/\b(?:0x)?[0-9a-f]*\d[0-9a-f]*[a-f][0-9a-f]*\b|\b(?:0x)?[0-9a-f]*[a-f][0-9a-f]*\d[0-9a-f]*\b/gi, '<hex>'],
  [/'[^']*'|"[^"]*"/g, '<str>'],
  [/\d+(?:\.\d+)?/g, '<n>']
]

/** Removes the variable parts of an error message so repeated errors look the same. */
export function normalizeMessage(message: string): string {
  let out = message
  for (const [pattern, token] of RULES) {
    out = out.replace(pattern, (match) => (isToken(match) ? match : token))
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE)
}

const TOKENS = new Set(['<ts>', '<uuid>', '<email>', '<token>', '<ip>', '<hex>', '<str>', '<n>'])
const isToken = (s: string) => TOKENS.has(s)

export interface DedupConfig {
  fields: readonly ('service' | 'env' | 'error_kind' | 'logger')[]
  stackFrames: number
}

export interface Fingerprint {
  hash: string
  normalizedMessage: string
}

/** Stable hash of an error event (ADR 0004). */
export function fingerprint(event: LogEvent, dedup: DedupConfig): Fingerprint {
  const fieldValues = dedup.fields.map((field) => {
    switch (field) {
      case 'service':
        return event.service ?? ''
      case 'env':
        return event.env ?? ''
      case 'error_kind':
        return event.errorKind ?? ''
      case 'logger':
        return event.logger ?? ''
    }
  })
  const normalizedMessage = normalizeMessage(event.errorMessage)
  const frames = pickFrames(event.stack, dedup.stackFrames)
  const hash = createHash('sha256')
    .update(JSON.stringify([dedup.fields, fieldValues, normalizedMessage, frames]))
    .digest('hex')
  return { hash, normalizedMessage }
}
