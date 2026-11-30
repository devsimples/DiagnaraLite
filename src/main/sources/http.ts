import { SourceError, redact } from './errors'

/** Neutral on purpose: it shows up in the provider's audit data (ADR 0003). */
export const USER_AGENT = 'log-poller/0.1.0'
const TIMEOUT_MS = 120_000
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000

export interface HttpResult {
  status: number
  headers: Headers
  body: unknown
  /** Start of the response text, with the keys removed, for error messages. */
  snippet: string
}

/**
 * One JSON request to a log provider. Network errors and 5xx become `unreachable`, 429 becomes `rate_limited`;
 * other statuses are returned for the adapter to classify. Messages never carry the keys.
 */
export async function requestJson(url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: unknown }, secrets: string[]): Promise<HttpResult> {
  let res: Response
  try {
    res = await fetch(url, {
      method: init.method,
      headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (error) {
    const cause = error instanceof Error ? ((error.cause as Error | undefined)?.message ?? error.message) : String(error)
    throw new SourceError('unreachable', redact(`cannot reach ${new URL(url).host}: ${cause}`, secrets))
  }
  const text = await res.text()
  const snippet = redact(text.slice(0, 300), secrets)
  if (res.status === 429) {
    const reset = Number(res.headers.get('x-ratelimit-reset'))
    const wait = Number.isFinite(reset) && reset > 0 ? reset * 1000 : DEFAULT_RATE_LIMIT_WAIT_MS
    throw new SourceError('rate_limited', `${new URL(url).host} is rate limiting requests; trying again in ${Math.ceil(wait / 1000)} s`, Date.now() + wait)
  }
  if (res.status >= 500) throw new SourceError('unreachable', `${new URL(url).host} answered ${res.status}: ${snippet}`)
  let body: unknown
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    body = undefined
  }
  return { status: res.status, headers: res.headers, body, snippet }
}
