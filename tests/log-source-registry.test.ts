import { beforeEach, describe, expect, it } from 'vitest'
import type { Catalog } from '@shared/catalog'
import type { LogSourceEntry, LogSourceTestResult } from '@shared/log-sources'
import { emptyCatalog } from '../src/main/catalog/catalog'
import type { PipelineSource } from '../src/main/pipelines/schema'
import type { PollParams, PollResult } from '../src/main/sources/datadog/poll-script'
import { MemorySecretStore } from '../src/main/sources/datadog/oauth'
import { SourceError } from '../src/main/sources/errors'
import { DatadogMetricsApi } from '../src/main/sources/datadog/metrics'
import { LogSourceRegistry, type McpLogClient, type SourceAdapter } from '../src/main/sources/registry'

const params: PollParams = { query: 'q', from: '2026-11-18T10:00:00.000Z', to: '2026-11-18T10:10:00.000Z', pageLimit: 10, maxPages: 1 }
const empty: PollResult = { events: [], truncated: false, warnings: [] }

class FakeAdapter implements SourceAdapter {
  polls = 0
  active = 0
  maxActive = 0
  next: (() => Promise<PollResult>)[] = []
  testResult: LogSourceTestResult = { state: 'connected', detail: 'ok' }
  constructor(
    readonly entry: LogSourceEntry,
    readonly secrets: Record<string, string>,
    readonly source?: PipelineSource
  ) {}
  async poll(): Promise<PollResult> {
    this.polls++
    this.active++
    this.maxActive = Math.max(this.maxActive, this.active)
    try {
      return await (this.next.shift() ?? (async () => empty))()
    } finally {
      this.active--
    }
  }
  async test() {
    return this.testResult
  }
}

let catalog: Catalog
let secrets: MemorySecretStore
let now: number
let adapters: FakeAdapter[]
let registry: LogSourceRegistry
let mcp: McpLogClient & { polls: number }
const states: { name: string; state: string }[] = []

const src = (connection: string): PipelineSource => ({ connection, query: 'q', intervalMs: 60_000, lookbackMs: 600_000 })
const adapterFor = (name: string) => {
  const a = adapters.filter((x) => x.secrets.__name === name).at(-1)
  if (!a) throw new Error(`no adapter for ${name}`)
  return a
}

beforeEach(async () => {
  catalog = {
    ...emptyCatalog(),
    logSources: {
      dd: { provider: 'datadog', auth: 'api_keys', site: 'US1' },
      nr: { provider: 'newrelic', region: 'US', accountId: 1 }
    }
  }
  secrets = new MemorySecretStore()
  await secrets.set('log-source:dd:api_key', 'apikey-AAAA1111')
  await secrets.set('log-source:dd:app_key', 'appkey-BBBB2222')
  now = 1_000_000
  adapters = []
  states.length = 0
  mcp = {
    polls: 0,
    status: 'connected',
    async poll() {
      this.polls++
      if (this.status === 'needs_login') throw new Error('Sign in to Datadog in Settings to start polling.')
      return empty
    },
    async check() {
      return this.status
    },
    async signIn() {
      this.status = 'connected'
    }
  }
  registry = new LogSourceRegistry({
    catalog: () => catalog,
    secrets,
    now: () => now,
    mcpClient: () => mcp,
    createAdapter: (entry, keys, source) => {
      const name = Object.entries(catalog.logSources).find(([, e]) => e === entry)?.[0] ?? '?'
      const a = new FakeAdapter(entry, { ...keys, __name: name }, source)
      adapters.push(a)
      return a
    }
  })
  registry.on('changed', (c: { name: string; state: string }) => states.push({ name: c.name, state: c.state }))
})

describe('LogSourceRegistry', () => {
  it('polls through the adapter with the stored keys and records the connection as connected', async () => {
    await registry.sourceFor(src('dd')).poll(params)
    const a = adapterFor('dd')
    expect(a.secrets).toMatchObject({ api_key: 'apikey-AAAA1111', app_key: 'appkey-BBBB2222' })
    const [view] = await registry.views([{ name: 'p1', connection: 'dd' }])
    expect(view).toMatchObject({ name: 'dd', state: 'connected', lastOkAt: new Date(now).toISOString(), pipelines: ['p1'], implicit: false })
  })

  it('reports missing keys without calling the provider', async () => {
    const e = await registry.sourceFor(src('nr')).poll(params).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(SourceError)
    expect((e as SourceError).state).toBe('missing_keys')
    expect(adapters).toHaveLength(0)
    expect(registry.blockedReason('nr')).toMatch(/keys/)
  })

  it('stops calling the provider after a refused key until the connection is tested again', async () => {
    await registry.sourceFor(src('dd')).poll(params)
    const a = adapterFor('dd')
    a.next.push(async () => {
      throw new SourceError('invalid_keys', 'refused')
    })
    await expect(registry.sourceFor(src('dd')).poll(params)).rejects.toThrow('refused')
    expect(registry.blockedReason('dd')).toMatch(/refused/)
    await expect(registry.sourceFor(src('dd')).poll(params)).rejects.toThrow()
    expect(a.polls).toBe(2)

    expect(await registry.test('dd')).toEqual({ state: 'connected', detail: 'ok' })
    expect(registry.blockedReason('dd')).toBeUndefined()
  })

  it('waits for the rate limit reset before polling again', async () => {
    await registry.sourceFor(src('dd')).poll(params)
    const a = adapterFor('dd')
    a.next.push(async () => {
      throw new SourceError('rate_limited', 'slow down', now + 30_000)
    })
    await expect(registry.sourceFor(src('dd')).poll(params)).rejects.toThrow()
    expect(registry.blockedReason('dd')).toMatch(/slow down/)
    now += 30_001
    expect(registry.blockedReason('dd')).toBeUndefined()
    await registry.sourceFor(src('dd')).poll(params)
    expect(a.polls).toBe(3)
  })

  it('keeps polling after a network error', async () => {
    await registry.sourceFor(src('dd')).poll(params)
    adapterFor('dd').next.push(async () => {
      throw new SourceError('unreachable', 'down')
    })
    await expect(registry.sourceFor(src('dd')).poll(params)).rejects.toThrow()
    expect(registry.blockedReason('dd')).toBeUndefined()
  })

  it('runs one poll at a time per connection', async () => {
    await registry.sourceFor(src('dd')).poll(params)
    const a = adapterFor('dd')
    const slow = () => new Promise<PollResult>((r) => setTimeout(() => r(empty), 20))
    a.next.push(slow, slow)
    await Promise.all([registry.sourceFor(src('dd')).poll(params), registry.sourceFor(src('dd')).poll(params)])
    expect(a.maxActive).toBe(1)
  })

  it('uses new keys and clears the block once they are stored', async () => {
    await registry.sourceFor(src('dd')).poll(params)
    adapterFor('dd').next.push(async () => {
      throw new SourceError('invalid_keys', 'refused')
    })
    await expect(registry.sourceFor(src('dd')).poll(params)).rejects.toThrow()
    await registry.storeSecrets('dd', catalog.logSources.dd!, { app_key: 'appkey-NEW-3333' })
    expect(registry.blockedReason('dd')).toBeUndefined()
    await registry.sourceFor(src('dd')).poll(params)
    expect(adapterFor('dd').secrets).toMatchObject({ api_key: 'apikey-AAAA1111', app_key: 'appkey-NEW-3333' })
  })

  it('deletes keys the new entry no longer uses', async () => {
    await registry.storeSecrets('dd', { provider: 'datadog', auth: 'mcp_oauth', mcpServer: 'datadog' }, {})
    expect(await secrets.get('log-source:dd:api_key')).toBeUndefined()
    expect(await secrets.get('log-source:dd:app_key')).toBeUndefined()
  })

  it('shows only the last four characters of each key', async () => {
    const [view] = await registry.views([])
    expect(view?.keyHints).toEqual({ api_key: '1111', app_key: '2222' })
    expect(JSON.stringify(await registry.views([]))).not.toContain('apikey-AAAA1111')
  })

  it('tests a form before saving, falling back to stored keys for fields left empty', async () => {
    const r = await registry.testInput({ name: 'dd', entry: { provider: 'datadog', auth: 'api_keys', site: 'EU1' }, secrets: { api_key: 'typed-key-9999' } })
    expect(r.state).toBe('connected')
    expect(adapters.at(-1)?.secrets).toMatchObject({ api_key: 'typed-key-9999', app_key: 'appkey-BBBB2222' })
    expect(adapters.at(-1)?.entry).toMatchObject({ site: 'EU1' })
  })

  it('serves old-format pipelines through the Datadog MCP client and asks for sign-in when it needs one', async () => {
    const legacy: PipelineSource = { ...src('mcp:datadog'), implicitMcpServer: 'datadog' }
    await registry.sourceFor(legacy).poll(params)
    expect(mcp.polls).toBe(1)
    mcp.status = 'needs_login'
    const e = (await registry.sourceFor(legacy).poll(params).catch((x: unknown) => x)) as SourceError
    expect(e.state).toBe('sign_in_needed')
    const views = await registry.views([{ name: 'old', connection: 'mcp:datadog' }])
    expect(views.find((v) => v.name === 'mcp:datadog')).toMatchObject({ implicit: true, state: 'sign_in_needed', entry: { auth: 'mcp_oauth', mcpServer: 'datadog' } })
    await registry.signIn('mcp:datadog')
    expect(registry.blockedReason('mcp:datadog')).toBeUndefined()
  })

  it('announces each change of state once', async () => {
    await registry.sourceFor(src('dd')).poll(params)
    await registry.sourceFor(src('dd')).poll(params)
    expect(states).toEqual([{ name: 'dd', state: 'connected' }])
  })
})

describe('LogSourceRegistry.metricsApi', () => {
  it('builds the Datadog metrics client with the stored keys', async () => {
    const api = await registry.metricsApi('dd')
    expect(api).toBeInstanceOf(DatadogMetricsApi)
  })

  it('refuses a source the pre-check cannot read', async () => {
    await expect(registry.metricsApi('nr')).rejects.toThrow(/Datadog log source with keys/)
    await expect(registry.metricsApi('missing')).rejects.toThrow(/not a log source/)
  })

  it('asks for the keys when they are missing', async () => {
    await secrets.delete('log-source:dd:app_key')
    await expect(registry.metricsApi('dd')).rejects.toMatchObject({ state: 'missing_keys' })
  })
})
