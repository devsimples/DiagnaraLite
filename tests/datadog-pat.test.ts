import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { secretFieldsOf } from '@shared/log-sources'
import { parseCatalog } from '../src/main/catalog/catalog'
import { setLogSource } from '../src/main/catalog/edit'
import { DatadogApiSource } from '../src/main/sources/datadog/rest'
import { emptyForm, formToInput } from '../src/renderer/src/components/log-source-form'

const PAT = 'ddpat_alias_SECRET0000'

let server: Server
let base: string
let handler: (req: IncomingMessage, res: ServerResponse) => void
const requests: { url: string; headers: IncomingMessage['headers'] }[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      requests.push({ url: req.url ?? '', headers: req.headers })
      handler(req, res)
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
const source = () => new DatadogApiSource({ site: 'US1', pat: PAT, baseUrl: base })

describe('Datadog personal access token', () => {
  it('is a Datadog auth method in the catalog, with one secret', () => {
    const r = parseCatalog('log_sources:\n  dd:\n    provider: datadog\n    auth: pat\n    site: EU1\n', '/home')
    expect(r.ok && r.catalog.logSources.dd).toEqual({ provider: 'datadog', auth: 'pat', site: 'EU1' })
    expect(secretFieldsOf({ provider: 'datadog', auth: 'pat', site: 'US1' })).toEqual(['pat'])
    const yaml = setLogSource('', 'dd', { provider: 'datadog', auth: 'pat', site: 'US1' })
    expect(parseCatalog(yaml, '/home')).toMatchObject({ ok: true, catalog: { logSources: { dd: { auth: 'pat' } } } })
  })

  it('searches logs with a bearer token and no API key', async () => {
    handler = (_req, res) => json(res, 200, { data: [], meta: { page: {} } })
    await source().poll({ query: 'q', from: 'a', to: 'b', pageLimit: 1, maxPages: 1 })
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${PAT}`)
    expect(requests[0]?.headers['dd-api-key']).toBeUndefined()
    expect(requests[0]?.headers['dd-application-key']).toBeUndefined()
  })

  it('tests with the log search alone and reads the result like the other methods', async () => {
    handler = (_req, res) => json(res, 200, { data: [], meta: { page: {} } }, { 'x-ratelimit-limit': '300', 'x-ratelimit-period': '60' })
    expect(await source().test()).toEqual({ state: 'connected', detail: 'Log search works. Search limit: 300 requests per 60 s.' })
    expect(requests.map((r) => r.url)).toEqual(['/api/v2/logs/events/search'])

    handler = (_req, res) => json(res, 401, { errors: ['Unauthorized'] })
    expect(await source().test()).toEqual({ state: 'invalid_keys', detail: expect.stringMatching(/personal access token/) })

    handler = (_req, res) => json(res, 403, { errors: ['Forbidden'] })
    expect(await source().test()).toEqual({ state: 'missing_permission', detail: expect.stringMatching(/logs_read_data/) })
  })

  it('asks for the token in the form', () => {
    const form = { ...emptyForm('datadog'), name: 'dd', auth: 'pat' as const }
    expect(formToInput(form, { isNew: true, keyHints: {} })).toEqual({ ok: false, error: 'Enter the Personal access token.' })
    expect(formToInput({ ...form, secrets: { pat: ' t ' } }, { isNew: true, keyHints: {} })).toEqual({
      ok: true,
      input: { name: 'dd', entry: { provider: 'datadog', auth: 'pat', site: 'US1' }, secrets: { pat: 't' } }
    })
  })
})
