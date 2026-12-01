import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { fingerprint, normalizeMessage } from '../src/main/dedup/fingerprint'
import type { LogEvent } from '@shared/signals'

const event = (over: Partial<LogEvent> = {}): LogEvent => ({
  id: 'a1',
  ts: '2026-11-18T00:29:41.163Z',
  service: 'billing-api',
  env: 'dev',
  status: 'error',
  errorKind: 'MissingServletRequestParameterException',
  errorMessage: "Required String parameter 'Application-Id' is not present",
  logger: 'com.acme.ApiAuthFilter',
  traceId: '00000000000000000000000000abc123',
  stack: [
    'at com.acme.ApiAuthFilter.doFilterInternal(ApiAuthFilter.java:140)',
    'at org.springframework.web.filter.OncePerRequestFilter.doFilter(OncePerRequestFilter.java:107)'
  ],
  ...over
})
const dedup = { fields: ['service', 'env', 'error_kind'] as const, stackFrames: 3 }

describe('normalizeMessage', () => {
  it('replaces the variable parts of a message', () => {
    expect(
      normalizeMessage(
        "Order 48213 failed for user ana@acme.com at 2026-11-18T00:29:41Z from 10.0.3.17: id 550e8400-e29b-41d4-a716-446655440000 token 9f86d081 key 'abc'"
      )
    ).toBe('Order <n> failed for user <email> at <ts> from <ip>: id <uuid> token <hex> key <str>')
  })

  it('replaces long random-looking ids such as request ids and base64 values', () => {
    expect(normalizeMessage('x-amz-cf-id: Qk9HVVMtQ0YtSUQtMDAwMDEtZXhhbXBsZS1yZXF1ZXN0LWlkLWFiY2Q==, ok')).toBe('x-amz-cf-id: <token>, ok')
    expect(normalizeMessage('session AbCdEfGh12345678XyZw expired')).toBe('session <token> expired')
  })

  it('collapses two requests of the same access error into one message', () => {
    const msg = (ip: string, root: string, cf: string, since: string) =>
      `Access denied. URL: /api/v1/users, Remote IP: ${ip}, Headers: [x-forwarded-for: 2001:db8:85a3::8a2e:370:7334, x-amzn-trace-id: Root=${root}, x-amz-cf-id: ${cf}, application-id: 3f2c1a9e-1111-4c2b-9d1e-0a0b0c0d0e0f], Query Params: [search={"modifiedAfter":"${since}"}], Username: someone@example.com, Error: Access is denied`
    const a = normalizeMessage(msg('10.0.1.23', '1-6a000001-0123456789abcdef01234567', 'Qk9HVVMtQ0YtSUQtMDAwMDEtZXhhbXBsZS1yZXF1ZXN0LWlkLWFiY2Q==', '1970-01-01T00:00:00Z'))
    const b = normalizeMessage(msg('10.0.2.45', '1-6a000002-fedcba9876543210fedcba98', 'Wm1GclpTMWpaaTFwWkMwd01EQXdNaTFsZUdGdGNHeGxMWEpsY1hWbA==', '2026-11-17T19:36:31Z'))
    expect(a).toBe(b)
  })

  it('keeps long plain words and identifiers without digits', () => {
    expect(normalizeMessage('MissingServletRequestParameterException thrown')).toBe('MissingServletRequestParameterException thrown')
  })

  it('is idempotent for any input', () => {
    fc.assert(fc.property(fc.string({ maxLength: 300 }), (s) => normalizeMessage(normalizeMessage(s)) === normalizeMessage(s)))
  })
})

describe('fingerprint', () => {
  it('is the same for the same error with different ids, timestamps and line numbers', () => {
    const other = event({ id: 'b2', ts: '2026-11-18T01:00:00Z', traceId: 'x', stack: ['at com.acme.ApiAuthFilter.doFilterInternal(ApiAuthFilter.java:141)'] })
    expect(fingerprint(other, dedup).hash).toBe(fingerprint(event({ stack: ['at com.acme.ApiAuthFilter.doFilterInternal(ApiAuthFilter.java:140)'] }), dedup).hash)
  })

  it('separates services and, when configured, environments', () => {
    expect(fingerprint(event({ service: 'other' }), dedup).hash).not.toBe(fingerprint(event(), dedup).hash)
    expect(fingerprint(event({ env: 'prod' }), dedup).hash).not.toBe(fingerprint(event(), dedup).hash)
    const noEnv = { fields: ['service', 'error_kind'] as const, stackFrames: 3 }
    expect(fingerprint(event({ env: 'prod' }), noEnv).hash).toBe(fingerprint(event(), noEnv).hash)
  })

  it('is the same for an error seen through two Spring proxies with different random names', () => {
    const through = (proxy: string) =>
      event({ stack: [`at com.example.shop.controller.v1.order.OrderControllerV1$$EnhancerBySpringCGLIB$$${proxy}.getOrder(<generated>)`] })
    expect(fingerprint(through('b835ea08'), dedup).hash).toBe(fingerprint(through('6eb4d89c'), dedup).hash)
  })

  it('returns the normalized message used in the hash', () => {
    expect(fingerprint(event(), dedup).normalizedMessage).toBe('Required String parameter <str> is not present')
  })
})
