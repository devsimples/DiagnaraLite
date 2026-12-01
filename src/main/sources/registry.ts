import { EventEmitter } from 'node:events'
import type { Catalog } from '@shared/catalog'
import {
  LOG_SOURCE_STATE_LABELS,
  secretFieldsOf,
  type LogSourceEntry,
  type LogSourceInput,
  type LogSourceState,
  type LogSourceTestResult,
  type LogSourceView
} from '@shared/log-sources'
import type { PipelineSource } from '../pipelines/schema'
import type { LogSource } from '../pipelines/poller'
import type { DatadogStatus } from './datadog/client'
import type { SecretStore } from './datadog/oauth'
import type { PollParams, PollResult } from './datadog/poll-script'
import { DatadogMetricsApi } from './datadog/metrics'
import { DatadogApiSource } from './datadog/rest'
import { SourceError } from './errors'
import { NewRelicSource } from './newrelic/nerdgraph'

/** What each provider adapter offers: a poll and a connection test. Neither involves Claude (spec 002, D0). */
export interface SourceAdapter {
  poll(params: PollParams): Promise<PollResult>
  test(): Promise<LogSourceTestResult>
}

/** The Datadog MCP client, polled with the Lite's own sign-in (ADR 0003). */
export interface McpLogClient {
  status: DatadogStatus
  poll(params: PollParams): Promise<PollResult>
  check(): Promise<DatadogStatus>
  signIn(): Promise<void>
}

export interface LogSourceRegistryOptions {
  catalog: () => Catalog
  secrets: SecretStore
  mcpClient: (server: string) => McpLogClient
  now?: () => number
  /** Builds the adapter of a key-based log source. Tests replace it. */
  createAdapter?: (entry: LogSourceEntry, keys: Record<string, string>, source?: PipelineSource) => SourceAdapter
  /** Provider URLs that replace the real ones, for smoke tests against fake servers. */
  endpoints?: SourceEndpoints
}

export interface SourceEndpoints {
  datadogApiUrl?: string
  newRelicGraphqlUrl?: string
}

export interface LogSourceChange {
  name: string
  state: LogSourceState
  previous: LogSourceState | undefined
  detail?: string
}

interface ConnectionState {
  state?: LogSourceState
  detail?: string
  lastOkAt?: number
  /** Epoch ms until which polls are skipped. Infinity until the engineer tests again or replaces the keys. */
  blockedUntil?: number
  chain: Promise<unknown>
}

const ALL_SECRET_FIELDS = ['api_key', 'app_key', 'pat', 'user_key']
/** A refused credential stops polling: repeating it only adds noise and can lock the key (spec 002, section 9). */
const BLOCKING: LogSourceState[] = ['missing_keys', 'invalid_keys', 'missing_permission', 'sign_in_needed']
const TEST_RATE_LIMIT_WAIT_MS = 60_000

export const secretKey = (name: string, field: string) => `log-source:${name}:${field}`

export function defaultAdapter(entry: LogSourceEntry, keys: Record<string, string>, source?: PipelineSource, endpoints: SourceEndpoints = {}): SourceAdapter {
  if (entry.provider === 'newrelic') {
    return new NewRelicSource({
      region: entry.region,
      accountId: entry.accountId,
      userKey: keys.user_key ?? '',
      eventType: source?.eventType ?? 'Log',
      ...(source?.fields ? { fields: source.fields } : {}),
      ...(endpoints.newRelicGraphqlUrl ? { graphqlUrl: endpoints.newRelicGraphqlUrl } : {})
    })
  }
  if (entry.auth === 'mcp_oauth') throw new Error('the Datadog MCP sign-in has no key-based adapter')
  const baseUrl = endpoints.datadogApiUrl ? { baseUrl: endpoints.datadogApiUrl } : {}
  if (entry.auth === 'pat') return new DatadogApiSource({ site: entry.site, pat: keys.pat ?? '', ...baseUrl })
  return new DatadogApiSource({ site: entry.site, apiKey: keys.api_key ?? '', appKey: keys.app_key ?? '', ...baseUrl })
}

/** Wraps the Datadog MCP client so its states read like the others. */
function mcpAdapter(client: McpLogClient): SourceAdapter {
  return {
    async poll(params) {
      try {
        return await client.poll(params)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (client.status === 'needs_login') throw new SourceError('sign_in_needed', message)
        throw new SourceError(client.status === 'error' ? 'unreachable' : 'error', message)
      }
    },
    async test() {
      const status = await client.check()
      if (status === 'connected') return { state: 'connected', detail: 'Signed in through the Datadog MCP server.' }
      if (status === 'needs_login') return { state: 'sign_in_needed', detail: 'Sign in to Datadog to start polling.' }
      return { state: 'unreachable', detail: 'Cannot reach the Datadog MCP server.' }
    }
  }
}

/**
 * The log sources pipelines read from: catalog entries, their encrypted keys and the state of each connection.
 * Emits `changed` (LogSourceChange) when a connection changes state. Holds no Electron imports (ADR 0001).
 */
export class LogSourceRegistry extends EventEmitter {
  private readonly states = new Map<string, ConnectionState>()
  /** By `<name>|<entry, pipeline options and keys version>`, so a change of any of them builds a new adapter. */
  private readonly adapters = new Map<string, SourceAdapter>()
  private readonly versions = new Map<string, number>()
  private readonly hints = new Map<string, Record<string, string>>()
  private readonly now: () => number
  private readonly createAdapter: NonNullable<LogSourceRegistryOptions['createAdapter']>

  constructor(private readonly opts: LogSourceRegistryOptions) {
    super()
    this.now = opts.now ?? Date.now
    this.createAdapter = opts.createAdapter ?? ((entry, keys, source) => defaultAdapter(entry, keys, source, opts.endpoints))
  }

  /** The catalog entry, or the implicit Datadog MCP entry of an old-format pipeline (`mcp:<server>`). */
  resolve(name: string): LogSourceEntry | undefined {
    if (name.startsWith('mcp:')) return { provider: 'datadog', auth: 'mcp_oauth', mcpServer: name.slice(4) }
    return this.opts.catalog().logSources[name]
  }

  /**
   * Dashboards, metrics and log counts for the review pre-check (ADR 0011), with the keys of a Datadog log source.
   * Built per call, so a key change applies to the next review.
   */
  async metricsApi(name: string): Promise<DatadogMetricsApi> {
    const entry = this.resolve(name)
    if (!entry) throw new SourceError('error', `'${name}' is not a log source of catalog.yaml; add it in Settings > Log sources`)
    if (entry.provider !== 'datadog' || entry.auth === 'mcp_oauth') {
      throw new SourceError('error', `'${name}' cannot be used by a review: the pre-check needs a Datadog log source with keys (API and application keys, or a personal access token)`)
    }
    const keys = await this.storedKeys(name, entry)
    const missing = secretFieldsOf(entry).filter((f) => !keys[f])
    if (missing.length) throw new SourceError('missing_keys', `The keys of '${name}' are missing. Add them in Settings > Log sources.`)
    const baseUrl = this.opts.endpoints?.datadogApiUrl ? { baseUrl: this.opts.endpoints.datadogApiUrl } : {}
    if (entry.auth === 'pat') return new DatadogMetricsApi({ site: entry.site, pat: keys.pat ?? '', ...baseUrl })
    return new DatadogMetricsApi({ site: entry.site, apiKey: keys.api_key ?? '', appKey: keys.app_key ?? '', ...baseUrl })
  }

  sourceFor(source: PipelineSource): LogSource {
    return { poll: (params) => this.poll(source, params) }
  }

  /** Why polls of this connection are skipped right now, or undefined when they run. */
  blockedReason(name: string): string | undefined {
    const s = this.states.get(name)
    if (!s?.blockedUntil || s.blockedUntil <= this.now()) return undefined
    return s.detail ?? (s.state ? LOG_SOURCE_STATE_LABELS[s.state] : 'blocked')
  }

  async test(name: string): Promise<LogSourceTestResult> {
    const entry = this.resolve(name)
    if (!entry) return { state: 'error', detail: `'${name}' is not a log source of catalog.yaml` }
    return this.serial(name, async () => {
      const result = await this.runTest(name, entry, await this.storedKeys(name, entry))
      this.record(name, result.state, result.detail, result.state === 'rate_limited' ? this.now() + TEST_RATE_LIMIT_WAIT_MS : undefined)
      return result
    })
  }

  /** Tests what a form holds, without saving. Empty key fields fall back to the stored keys of the same name. */
  async testInput(input: LogSourceInput): Promise<LogSourceTestResult> {
    const stored = this.resolve(input.name) ? await this.storedKeys(input.name, input.entry) : {}
    const typed = Object.fromEntries(Object.entries(input.secrets).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, v.trim()]))
    return this.runTest(input.name, input.entry, { ...stored, ...typed })
  }

  /**
   * Stores the keys given; fields left out keep their value. Keys the entry no longer uses, after a change of
   * provider or sign-in, are deleted. The connection starts over as Not tested.
   */
  async storeSecrets(name: string, entry: LogSourceEntry, keys: Record<string, string>): Promise<void> {
    const used = secretFieldsOf(entry)
    for (const field of used) {
      const value = keys[field]?.trim()
      if (value) await this.opts.secrets.set(secretKey(name, field), value)
    }
    for (const field of ALL_SECRET_FIELDS) if (!used.includes(field)) await this.opts.secrets.delete(secretKey(name, field))
    this.versions.set(name, (this.versions.get(name) ?? 0) + 1)
    this.clearHints(name)
    this.record(name, 'not_tested', undefined, undefined)
  }

  /** Deletes the keys and the state of a removed log source. */
  async forget(name: string): Promise<void> {
    for (const field of ALL_SECRET_FIELDS) await this.opts.secrets.delete(secretKey(name, field))
    this.clearHints(name)
    for (const key of [...this.adapters.keys()]) if (key.startsWith(`${name}|`)) this.adapters.delete(key)
    this.states.delete(name)
    this.versions.delete(name)
  }

  async signIn(name: string): Promise<void> {
    const entry = this.resolve(name)
    if (!entry || entry.provider !== 'datadog' || entry.auth !== 'mcp_oauth') throw new Error(`'${name}' does not sign in through the Datadog MCP server`)
    await this.opts.mcpClient(entry.mcpServer).signIn()
    this.record(name, 'connected', 'Signed in through the Datadog MCP server.', undefined, true)
  }

  /** Tests every catalog log source and the given implicit ones, for example at startup. */
  async checkAll(extra: string[] = []): Promise<void> {
    const names = new Set([...Object.keys(this.opts.catalog().logSources), ...extra])
    await Promise.all([...names].map((n) => this.test(n).catch(() => undefined)))
  }

  /** What Settings shows: catalog log sources plus the implicit ones pipelines use. Never a key, only its last four characters. */
  async views(pipelines: { name: string; connection: string }[]): Promise<LogSourceView[]> {
    const names = [...Object.keys(this.opts.catalog().logSources)]
    for (const p of pipelines) if (p.connection.startsWith('mcp:') && !names.includes(p.connection)) names.push(p.connection)
    const views: LogSourceView[] = []
    for (const name of names) {
      const entry = this.resolve(name)
      if (!entry) continue
      const keyHints = await this.keyHints(name, entry)
      const missing = secretFieldsOf(entry).some((f) => !keyHints[f])
      const s = this.states.get(name)
      views.push({
        name,
        entry,
        state: missing ? 'missing_keys' : (s?.state ?? 'not_tested'),
        ...(s?.detail && !missing ? { detail: s.detail } : {}),
        ...(s?.lastOkAt ? { lastOkAt: new Date(s.lastOkAt).toISOString() } : {}),
        pipelines: pipelines.filter((p) => p.connection === name).map((p) => p.name),
        implicit: name.startsWith('mcp:'),
        keyHints
      })
    }
    return views
  }

  private async poll(source: PipelineSource, params: PollParams): Promise<PollResult> {
    const name = source.connection
    return this.serial(name, async () => {
      const blocked = this.blockedReason(name)
      if (blocked) throw new SourceError(this.states.get(name)?.state ?? 'error', blocked)
      const entry = this.resolve(name)
      if (!entry) throw new SourceError('error', `'${name}' is not a log source of catalog.yaml; add it in Settings > Log sources`)
      try {
        const result = await (await this.adapterFor(name, entry, source)).poll(params)
        this.record(name, 'connected', undefined, undefined, true)
        return result
      } catch (error) {
        if (error instanceof SourceError) {
          const until = BLOCKING.includes(error.state) ? Infinity : error.state === 'rate_limited' ? error.retryAt : undefined
          this.record(name, error.state, error.message, until)
        } else {
          this.record(name, 'error', error instanceof Error ? error.message : String(error), undefined)
        }
        throw error
      }
    })
  }

  private async runTest(name: string, entry: LogSourceEntry, keys: Record<string, string>): Promise<LogSourceTestResult> {
    if (entry.provider === 'datadog' && entry.auth === 'mcp_oauth') return mcpAdapter(this.opts.mcpClient(entry.mcpServer)).test()
    const missing = secretFieldsOf(entry).filter((f) => !keys[f])
    if (missing.length) return { state: 'missing_keys', detail: `Add the ${missing.join(' and ').replace(/_/g, ' ')} in Settings > Log sources.` }
    try {
      return await this.createAdapter(entry, keys).test()
    } catch (error) {
      if (error instanceof SourceError) return { state: error.state, detail: error.message }
      return { state: 'error', detail: `${name}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  private async adapterFor(name: string, entry: LogSourceEntry, source: PipelineSource): Promise<SourceAdapter> {
    if (entry.provider === 'datadog' && entry.auth === 'mcp_oauth') return mcpAdapter(this.opts.mcpClient(entry.mcpServer))
    const key = JSON.stringify([entry, source.eventType ?? null, source.fields ?? null, this.versions.get(name) ?? 0])
    const cached = this.adapters.get(`${name}|${key}`)
    if (cached) return cached
    const keys = await this.storedKeys(name, entry)
    const missing = secretFieldsOf(entry).filter((f) => !keys[f])
    if (missing.length) throw new SourceError('missing_keys', `The keys of '${name}' are missing. Add them in Settings > Log sources.`)
    const adapter = this.createAdapter(entry, keys, source)
    this.adapters.set(`${name}|${key}`, adapter)
    return adapter
  }

  /** Last four characters of each stored key. Cached, because Settings refreshes after every tick. */
  private async keyHints(name: string, entry: LogSourceEntry): Promise<Record<string, string>> {
    const cacheKey = `${name}|${secretFieldsOf(entry).join(',')}`
    const cached = this.hints.get(cacheKey)
    if (cached) return cached
    const hints = Object.fromEntries(Object.entries(await this.storedKeys(name, entry)).map(([field, value]) => [field, value.slice(-4)]))
    this.hints.set(cacheKey, hints)
    return hints
  }

  private async storedKeys(name: string, entry: LogSourceEntry): Promise<Record<string, string>> {
    const keys: Record<string, string> = {}
    for (const field of secretFieldsOf(entry)) {
      const value = await this.opts.secrets.get(secretKey(name, field))
      if (value) keys[field] = value
    }
    return keys
  }

  private clearHints(name: string): void {
    for (const key of [...this.hints.keys()]) if (key.startsWith(`${name}|`)) this.hints.delete(key)
  }

  private state(name: string): ConnectionState {
    let s = this.states.get(name)
    if (!s) {
      s = { chain: Promise.resolve() }
      this.states.set(name, s)
    }
    return s
  }

  /** One poll or test at a time per connection, so several pipelines do not add up their queries (spec 002, section 9). */
  private serial<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const s = this.state(name)
    const run = s.chain.then(fn, fn)
    s.chain = run.catch(() => undefined)
    return run
  }

  private record(name: string, state: LogSourceState, detail: string | undefined, blockedUntil: number | undefined, ok = state === 'connected'): void {
    const s = this.state(name)
    const previous = s.state
    s.state = state
    s.detail = detail
    s.blockedUntil = blockedUntil
    if (ok) s.lastOkAt = this.now()
    if (previous !== state) this.emit('changed', { name, state, previous, ...(detail ? { detail } : {}) } satisfies LogSourceChange)
  }
}
