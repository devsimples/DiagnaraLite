import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DatadogMetricsApi } from '../src/main/sources/datadog/metrics'
import { SourceError } from '../src/main/sources/errors'

const API_KEY = 'api-key-0000-SECRET-1111'
const APP_KEY = 'app-key-2222-SECRET-3333'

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

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
const api = () => new DatadogMetricsApi({ site: 'US1', apiKey: API_KEY, appKey: APP_KEY, baseUrl: base })

describe('DatadogMetricsApi', () => {
  it('reads a dashboard definition with the key pair', async () => {
    handler = (_req, _body, res) => json(res, 200, { title: 'Checkout health', widgets: [] })
    const dashboard = await api().dashboard('abc-def-ghi')
    expect(dashboard).toEqual({ title: 'Checkout health', widgets: [] })
    expect(requests[0]).toMatchObject({ method: 'GET', url: '/api/v1/dashboard/abc-def-ghi' })
    expect(requests[0]?.headers['dd-api-key']).toBe(API_KEY)
    expect(requests[0]?.headers['dd-application-key']).toBe(APP_KEY)
  })

  it('names the missing scope when the application key may not read dashboards', async () => {
    handler = (_req, _body, res) => json(res, 403, { errors: ['Forbidden'] })
    const error = await api().dashboard('abc').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SourceError)
    expect(error).toMatchObject({ state: 'missing_permission', message: expect.stringMatching(/dashboards_read/) })
  })

  it('queries a metric over a window and returns each series', async () => {
    handler = (_req, _body, res) =>
      json(res, 200, {
        status: 'ok',
        series: [
          { scope: 'env:prod,route:a', metric: 'checkout.errors', pointlist: [[1, 2], [2, null], [3, 4]] },
          { scope: 'env:prod,route:b', metric: 'checkout.errors', pointlist: [] }
        ]
      })
    const series = await api().queryMetrics('sum:checkout.errors{env:prod} by {route}.as_count()', new Date('2026-11-30T00:00:00Z'), new Date('2026-11-30T01:00:00Z'))
    expect(series).toEqual([
      { scope: 'env:prod,route:a', points: [2, 4] },
      { scope: 'env:prod,route:b', points: [] }
    ])
    const url = new URL(requests[0]?.url ?? '', base)
    expect(url.pathname).toBe('/api/v1/query')
    expect(url.searchParams.get('from')).toBe(String(Date.parse('2026-11-30T00:00:00Z') / 1000))
    expect(url.searchParams.get('to')).toBe(String(Date.parse('2026-11-30T01:00:00Z') / 1000))
    expect(url.searchParams.get('query')).toBe('sum:checkout.errors{env:prod} by {route}.as_count()')
  })

  it('reports a query Datadog rejects as a broken query, with the keys removed', async () => {
    handler = (_req, _body, res) => json(res, 400, { errors: [`Error parsing query near ${APP_KEY}`] })
    const error = await api().queryMetrics('sum:bad{', new Date(0), new Date(1000)).catch((e: unknown) => e)
    expect(error).toMatchObject({ state: 'error', message: expect.stringMatching(/400/) })
    expect((error as Error).message).not.toContain(APP_KEY)
  })

  it('counts logs with the aggregate API', async () => {
    handler = (_req, _body, res) => json(res, 200, { data: { buckets: [{ computes: { c0: 42 } }] } })
    const count = await api().countLogs('service:checkout status:error', new Date('2026-11-30T00:00:00Z'), new Date('2026-11-30T01:00:00Z'))
    expect(count).toBe(42)
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/api/v2/logs/analytics/aggregate' })
    expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({
      compute: [{ aggregation: 'count' }],
      filter: { query: 'service:checkout status:error', from: '2026-11-30T00:00:00.000Z', to: '2026-11-30T01:00:00.000Z' }
    })
  })

  it('counts zero when no bucket comes back', async () => {
    handler = (_req, _body, res) => json(res, 200, { data: { buckets: [] } })
    expect(await api().countLogs('x', new Date(0), new Date(1000))).toBe(0)
  })

  it('uses a personal access token as a bearer token', async () => {
    handler = (_req, _body, res) => json(res, 200, { title: 't', widgets: [] })
    await new DatadogMetricsApi({ site: 'US1', pat: 'pat-SECRET-9999', baseUrl: base }).dashboard('x')
    expect(requests[0]?.headers.authorization).toBe('Bearer pat-SECRET-9999')
    expect(requests[0]?.headers['dd-api-key']).toBeUndefined()
  })
})
