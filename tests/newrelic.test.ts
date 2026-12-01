import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mapNewRelicRow } from '../src/main/sources/newrelic/map'
import { NewRelicSource } from '../src/main/sources/newrelic/nerdgraph'
import { SourceError } from '../src/main/sources/errors'

const USER_KEY = 'NRAK-USERKEY-SECRET-9999'
const T0 = Date.parse('2026-11-18T10:00:00.000Z')

let server: Server
let base: string
let handler: (body: { query: string; variables: { accountId: number; nrql: string } }, res: ServerResponse) => void
const requests: { headers: IncomingMessage['headers']; body: { query: string; variables: { accountId: number; nrql: string } } }[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw)
      requests.push({ headers: req.headers, body })
      handler(body, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))
beforeEach(() => {
  requests.length = 0
})

const send = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}
const results = (rows: unknown[]) => ({ data: { actor: { account: { id: 1, name: 'Acme', nrql: { results: rows } } } } })

const source = (extra: Partial<ConstructorParameters<typeof NewRelicSource>[0]> = {}) =>
  new NewRelicSource({ region: 'US', accountId: 1234, userKey: USER_KEY, eventType: 'Log', graphqlUrl: base, ...extra })
const params = { query: "level = 'ERROR'", from: new Date(T0).toISOString(), to: new Date(T0 + 600_000).toISOString(), pageLimit: 1000, maxPages: 3 }

async function sourceError(p: Promise<unknown>): Promise<SourceError> {
  try {
    await p
  } catch (error) {
    if (error instanceof SourceError) return error
    throw error
  }
  throw new Error('expected a SourceError')
}

describe('mapNewRelicRow', () => {
  it('maps a Log row with the default attributes', () => {
    expect(
      mapNewRelicRow(
        {
          messageId: 'm-1',
          timestamp: T0,
          'service.name': 'aaa',
          environment: 'prod',
          level: 'ERROR',
          'error.class': 'java.lang.IllegalStateException',
          'error.message': 'boom',
          message: 'ignored when error.message exists',
          'logger.name': 'com.acme.Svc',
          'trace.id': 'tr-1',
          'error.stack': 'java.lang.IllegalStateException: boom\n\tat com.acme.A.run(A.java:1)'
        },
        'Log'
      )
    ).toEqual({
      id: 'm-1',
      ts: '2026-11-18T10:00:00.000Z',
      service: 'aaa',
      env: 'prod',
      status: 'ERROR',
      errorKind: 'java.lang.IllegalStateException',
      errorMessage: 'boom',
      logger: 'com.acme.Svc',
      traceId: 'tr-1',
      stack: ['at com.acme.A.run(A.java:1)']
    })
  })

  it('falls back to entity.name and message, and derives a stable id when the row has no messageId', () => {
    const row = { timestamp: T0, 'entity.name': 'bbb', message: 'plain failure' }
    const a = mapNewRelicRow(row, 'Log')
    expect(a).toMatchObject({ service: 'bbb', errorMessage: 'plain failure', errorKind: null, stack: [] })
    expect(a.id).toMatch(/^nr-[0-9a-f]{16}$/)
    expect(mapNewRelicRow({ ...row }, 'Log').id).toBe(a.id)
    expect(mapNewRelicRow({ ...row, message: 'other' }, 'Log').id).not.toBe(a.id)
  })

  it('maps a TransactionError row from appName and the error attributes', () => {
    expect(mapNewRelicRow({ timestamp: T0, appName: 'aaa', 'error.class': 'Boom', 'error.message': 'bad', 'trace.id': 't' }, 'TransactionError')).toMatchObject({
      service: 'aaa',
      errorKind: 'Boom',
      errorMessage: 'bad',
      traceId: 't',
      logger: null
    })
  })

  it('reads a field from the attribute the pipeline names', () => {
    expect(mapNewRelicRow({ timestamp: T0, 'service.name': 'x', 'app.name': 'from-fields', message: 'm' }, 'Log', { service: 'app.name' }).service).toBe('from-fields')
  })
})

describe('NewRelicSource.poll', () => {
  it('runs the NRQL for the window through NerdGraph with the user key and a neutral user agent', async () => {
    handler = (_b, res) => send(res, 200, results([{ messageId: 'a', timestamp: T0 + 1000, message: 'x' }]))
    const r = await source().poll(params)
    expect(requests[0]?.headers).toMatchObject({ 'api-key': USER_KEY, 'user-agent': expect.stringMatching(/^log-poller\//) })
    expect(requests[0]?.body.variables).toEqual({
      accountId: 1234,
      nrql: `SELECT * FROM Log WHERE (level = 'ERROR') SINCE ${T0} UNTIL ${T0 + 600_000} ORDER BY timestamp ASC LIMIT MAX`
    })
    expect(r).toEqual({ events: [expect.objectContaining({ id: 'a' })], truncated: false, warnings: [] })
  })

  it('reads a full window in several queries from the last timestamp, without repeating events, and reports truncation', async () => {
    const page = (start: number) => Array.from({ length: 5000 }, (_, i) => ({ messageId: `m${start + i}`, timestamp: T0 + start + i, message: 'x' }))
    handler = (b, res) => {
      const since = Number(/SINCE (\d+)/.exec(b.variables.nrql)?.[1])
      send(res, 200, results(page(since - T0)))
    }
    const r = await source().poll(params)
    expect(requests.map((q) => Number(/SINCE (\d+)/.exec(q.body.variables.nrql)?.[1]) - T0)).toEqual([0, 4999, 9998])
    expect(new Set(r.events.map((e) => e.id)).size).toBe(r.events.length)
    expect(r.events).toHaveLength(14998)
    expect(r.truncated).toBe(true)
  })

  it('classifies a refused key as invalid keys and an unknown account as missing permission, without the key in messages', async () => {
    handler = (_b, res) => send(res, 401, { errors: [{ message: `Invalid API key ${USER_KEY}` }] })
    const refused = await sourceError(source().poll(params))
    expect(refused.state).toBe('invalid_keys')
    expect(refused.message).not.toContain(USER_KEY)

    handler = (_b, res) => send(res, 200, { errors: [{ message: 'Unauthorized: invalid credentials' }], data: null })
    expect((await sourceError(source().poll(params))).state).toBe('invalid_keys')

    handler = (_b, res) => send(res, 200, { data: { actor: { account: null } }, errors: [{ message: 'Account 1234 not found or no access' }] })
    expect((await sourceError(source().poll(params))).state).toBe('missing_permission')
  })

  it('reports an NRQL error as an error of the query', async () => {
    handler = (_b, res) => send(res, 200, { data: { actor: { account: { nrql: null } } }, errors: [{ message: 'NRQL Syntax Error: Error at line 1' }] })
    const e = await sourceError(source().poll(params))
    expect(e.state).toBe('error')
    expect(e.message).toMatch(/NRQL Syntax Error/)
  })
})

describe('NewRelicSource.test', () => {
  it('counts the events of the last five minutes in the account', async () => {
    handler = (_b, res) => send(res, 200, results([{ count: 12 }]))
    expect(await source().test()).toEqual({ state: 'connected', detail: 'Account Acme: 12 Log events in the last 5 minutes.' })
    expect(requests[0]?.body.variables.nrql).toBe('SELECT count(*) FROM Log SINCE 5 minutes ago')
  })

  it('reports invalid keys from the test as well', async () => {
    handler = (_b, res) => send(res, 403, { errors: [{ message: 'Forbidden' }] })
    expect(await source().test()).toMatchObject({ state: 'invalid_keys' })
  })
})
