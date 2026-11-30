import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DatadogApiSource } from '../src/main/sources/datadog/rest'
import { mapDatadogLog } from '../src/main/sources/datadog/map'
import { buildPollScript } from '../src/main/sources/datadog/poll-script'
import { SourceError } from '../src/main/sources/errors'

const API_KEY = 'api-key-0000-SECRET-1111'
const APP_KEY = 'app-key-2222-SECRET-3333'

/** A raw item of POST /api/v2/logs/events/search. */
const item = (id: string, ts: string, message = 'boom') => ({
  id,
  type: 'log',
  attributes: {
    timestamp: ts,
    service: 'svc',
    status: 'error',
    message,
    tags: ['env:prod', 'team:x'],
    attributes: {
      logger_name: 'com.acme.Svc',
      dd: { trace_id: 'tr-1' },
      error: { kind: 'java.lang.IllegalStateException', message, stack: 'java.lang.IllegalStateException: boom\n\tat com.acme.A.run(A.java:1)\n\tat com.acme.B.go(B.java:2)' }
    }
  }
})

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void
let server: Server
let base: string
let handler: Handler
const requests: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body })
      handler(req, body, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))
beforeEach(() => {
  requests.length = 0
})

const json = (res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(value))
}

const source = () => new DatadogApiSource({ site: 'US1', apiKey: API_KEY, appKey: APP_KEY, baseUrl: base })
const params = { query: 'service:svc status:error', from: '2026-11-18T10:00:00.000Z', to: '2026-11-18T10:10:00.000Z', pageLimit: 2, maxPages: 2 }

async function sourceError(p: Promise<unknown>): Promise<SourceError> {
  try {
    await p
  } catch (error) {
    if (error instanceof SourceError) return error
    throw error
  }
  throw new Error('expected a SourceError')
}

describe('DatadogApiSource.poll', () => {
  it('searches logs with both keys and a neutral user agent, follows the cursor and maps each log', async () => {
    handler = (_req, body, res) => {
      const cursor = (JSON.parse(body) as { page: { cursor?: string } }).page.cursor
      if (!cursor) json(res, 200, { data: [item('1', '2026-11-18T10:01:00.000Z'), item('2', '2026-11-18T10:02:00.000Z')], meta: { page: { after: 'c2' }, warnings: [{ title: 'slow' }] } })
      else json(res, 200, { data: [item('3', '2026-11-18T10:03:00.000Z')], meta: { page: {} } })
    }
    const r = await source().poll(params)
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/api/v2/logs/events/search' })
    expect(requests[0]?.headers).toMatchObject({ 'dd-api-key': API_KEY, 'dd-application-key': APP_KEY, 'user-agent': expect.stringMatching(/^log-poller\//) })
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({ filter: { query: params.query, from: params.from, to: params.to }, page: { limit: 2 }, sort: 'timestamp' })
    expect(JSON.parse(requests[1]?.body ?? '').page).toEqual({ limit: 2, cursor: 'c2' })
    expect(r.events.map((e) => e.id)).toEqual(['1', '2', '3'])
    expect(r.events[0]).toEqual({
      id: '1',
      ts: '2026-11-18T10:01:00.000Z',
      service: 'svc',
      env: 'prod',
      status: 'error',
      errorKind: 'java.lang.IllegalStateException',
      errorMessage: 'boom',
      logger: 'com.acme.Svc',
      traceId: 'tr-1',
      stack: ['at com.acme.A.run(A.java:1)', 'at com.acme.B.go(B.java:2)']
    })
    expect(r).toMatchObject({ truncated: false, warnings: ['slow'] })
  })

  it('reports truncated when pages remain after maxPages', async () => {
    handler = (_req, _body, res) => json(res, 200, { data: [item('x', '2026-11-18T10:01:00.000Z')], meta: { page: { after: 'more' } } })
    const r = await source().poll(params)
    expect(requests).toHaveLength(2)
    expect(r.truncated).toBe(true)
  })

  it('classifies a refused application key as missing permission, without the keys in the message', async () => {
    handler = (_req, _body, res) => json(res, 403, { errors: [`Forbidden for key ${APP_KEY}`] })
    const e = await sourceError(source().poll(params))
    expect(e.state).toBe('missing_permission')
    expect(e.message).toMatch(/logs_read_data/)
    expect(e.message).not.toContain(APP_KEY)
    expect(e.message).not.toContain(API_KEY)
  })

  it('classifies 429 as rate limited until the reset the server gives', async () => {
    handler = (_req, _body, res) => json(res, 429, { errors: ['Too many requests'] }, { 'x-ratelimit-reset': '42' })
    const before = Date.now()
    const e = await sourceError(source().poll(params))
    expect(e.state).toBe('rate_limited')
    expect(e.retryAt).toBeGreaterThanOrEqual(before + 42_000)
  })

  it('removes the keys from server text that ends up in an error message', async () => {
    handler = (_req, _body, res) => json(res, 502, { echo: `${API_KEY} ${APP_KEY}` })
    const e = await sourceError(source().poll(params))
    expect(e.message).toContain('***')
    expect(e.message).not.toContain(API_KEY)
    expect(e.message).not.toContain(APP_KEY)
  })

  it('classifies 5xx and network errors as unreachable', async () => {
    handler = (_req, _body, res) => json(res, 503, { errors: ['down'] })
    expect((await sourceError(source().poll(params))).state).toBe('unreachable')
    const offline = new DatadogApiSource({ site: 'US1', apiKey: API_KEY, appKey: APP_KEY, baseUrl: 'http://127.0.0.1:1' })
    expect((await sourceError(offline.poll(params))).state).toBe('unreachable')
  })
})

describe('DatadogApiSource.test', () => {
  it('reports an invalid API key from the validate endpoint', async () => {
    handler = (req, _body, res) => (req.url === '/api/v1/validate' ? json(res, 403, { errors: ['Forbidden'] }) : json(res, 200, { data: [] }))
    expect(await source().test()).toEqual({ state: 'invalid_keys', detail: expect.stringMatching(/API key/) })
  })

  it('reports a missing logs_read_data permission when the search is refused', async () => {
    handler = (req, _body, res) => (req.url === '/api/v1/validate' ? json(res, 200, { valid: true }) : json(res, 403, { errors: ['Forbidden'] }))
    expect(await source().test()).toEqual({ state: 'missing_permission', detail: expect.stringMatching(/logs_read_data/) })
  })

  it('reports connected with the search rate limit when both calls work', async () => {
    handler = (req, _body, res) =>
      req.url === '/api/v1/validate'
        ? json(res, 200, { valid: true })
        : json(res, 200, { data: [], meta: { page: {} } }, { 'x-ratelimit-limit': '300', 'x-ratelimit-period': '3600' })
    expect(await source().test()).toEqual({ state: 'connected', detail: 'Log search works. Search limit: 300 requests per 3600 s.' })
    expect(JSON.parse(requests[1]?.body ?? '')).toMatchObject({ filter: { from: 'now-5m', to: 'now' }, page: { limit: 1 } })
  })
})

describe('mapDatadogLog and the execute_code script', () => {
  it('map the same logs to the same events, so fingerprints match across both paths', async () => {
    const items = [item('1', '2026-11-18T10:01:00.000Z'), { id: '2', attributes: { timestamp: '2026-11-18T10:02:00.000Z', message: 'plain', tags: [], attributes: { stack_trace: 'x\n at a.B(C.java:3)' } } }]
    const script = buildPollScript({ ...params, pageLimit: 10, maxPages: 1 })
    const body = script.replace(/^import .*$/m, '')
    const v2 = { LogsApi: class { async listLogs() { return { data: items, meta: { page: {} } } } } }
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<{ events: unknown[] }>
    const run = new AsyncFunction('client', 'v2', body)
    const fromScript = await run({ createConfiguration: () => ({}) }, v2)
    expect(JSON.parse(JSON.stringify(fromScript.events))).toEqual(items.map((i) => mapDatadogLog(i)))
  })
})
