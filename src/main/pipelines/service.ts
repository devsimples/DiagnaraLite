import { EventEmitter } from 'node:events'
import type { Catalog } from '@shared/catalog'
import type { LogSourceView } from '@shared/log-sources'
import type { DryRunResult, PipelineReview, PipelineSummary, PipelineValidation, TickSummary } from '@shared/pipelines'
import type { LogSourceState } from '@shared/log-sources'
import type { McpServerEntry, AccessProfile } from '@shared/catalog'
import { z } from 'zod'
import type { LogEvent, SignatureStatus, SignatureSummary } from '@shared/signals'
import { emptyCatalog, loadCatalog } from '../catalog/catalog'
import type { Orm } from '../db/client'
import { SignatureStore } from '../signatures/store'
import { DatadogMcpClient } from '../sources/datadog/client'
import { resolveMcpServer } from '../sources/datadog/config'
import { DatadogOAuthProvider, type SecretStore } from '../sources/datadog/oauth'
import { LogSourceRegistry, type LogSourceRegistryOptions } from '../sources/registry'
import { Poller, type TickResult } from './poller'
import { PipelineRepository } from './repo'
import { Scheduler } from './scheduler'
import { parsePipelineYaml, pipelineYamlSchema } from './schema'
import { describePipeline } from './describe'
import { checkPipelineSource } from './source-check'

/** The catalog the general chat sees through `catalog_get` (story 004). Never carries a key. */
export interface ChatCatalog {
  errors?: { path: string; message: string }[]
  apps: Record<string, { description?: string; datadogService?: string }>
  databases: Catalog['databases']
  mcpServers: Record<string, McpServerEntry>
  profiles: Record<string, AccessProfile>
  logSources: { name: string; provider: string; where: string; state: LogSourceState; description?: string; pipelines: string[] }[]
}

/** The commented example `pipeline_schema` gives the chat. Keep in step with the one in CLAUDE.md. */
export const PIPELINE_EXAMPLE = `version: 1
name: aaa-errors                  # lowercase letters, numbers and dashes
description: New errors of the AAA service in production
workspace: aaa                    # optional: app of catalog.yaml, the folder investigations work in
source:
  connection: datadog-us1         # a log source of catalog_get; polling uses its API, never Claude
  query: "service:aaa env:prod status:error"   # provider syntax; for New Relic only the NRQL WHERE condition
  interval: 5m                    # at least 30s
  lookback: 15m                   # window of the first tick and of pipeline_dry_run
baseline:                         # optional: errors before "since" count as known
  since: "2026-11-30T00:00:00-03:00"
  window: 24h
dedup:
  fields: [service, env, error_kind]   # service, env, error_kind, logger
  stack_frames: 3
investigation:                    # optional: without it no Claude session is ever opened
  prompt: |
    Investigate this new AAA error. Report only.
  auto: false                     # true investigates every new error on its own and uses the plan
access:
  repos: [aaa]                    # apps of catalog.yaml investigations may read
  mcp: [datadog]                  # mcpServers keys of catalog_get
  profiles: []
  tools: []
limits:
  max_new_signatures_per_tick: 5
`

export interface PipelineServiceOptions {
  orm: Orm
  secrets: SecretStore
  homeDir: string
  appRoot: string
  catalogPath: string
  oauthCallbackPort: number
  openBrowser: (url: string) => void
  /** Extra MCP config checked first, for local testing (LITE_EXTRA_MCP_CONFIG). */
  extraMcpConfigPath?: string
  /** Replaces the provider adapters, for tests. */
  createAdapter?: LogSourceRegistryOptions['createAdapter']
  /** Fake provider URLs for smoke tests (LITE_DATADOG_API_URL, LITE_NEWRELIC_GRAPHQL_URL). */
  endpoints?: LogSourceRegistryOptions['endpoints']
}

/**
 * Pipelines, polling and signatures behind one API for IPC (slice 4). No Electron imports (ADR 0001).
 * Polling never involves Claude (spec 002, D0).
 * Events: `pipelines-changed`, `signatures-changed`, `log-sources-changed` (LogSourceChange), `new-signatures` (TickResult & { pipelineId }).
 */
export class PipelineService extends EventEmitter {
  readonly repo: PipelineRepository
  readonly signatures: SignatureStore
  readonly logSources: LogSourceRegistry
  private readonly poller: Poller
  private readonly scheduler: Scheduler
  private readonly mcpClients = new Map<string, DatadogMcpClient>()
  /** Last dry run per pipeline, kept in memory for the review card. */
  private readonly lastDryRuns = new Map<string, DryRunResult>()

  constructor(private readonly opts: PipelineServiceOptions) {
    super()
    this.repo = new PipelineRepository(opts.orm)
    this.signatures = new SignatureStore(opts.orm)
    this.logSources = new LogSourceRegistry({
      catalog: () => this.catalog().catalog ?? emptyCatalog(),
      secrets: opts.secrets,
      mcpClient: (server) => this.mcpClient(server),
      ...(opts.createAdapter ? { createAdapter: opts.createAdapter } : {}),
      ...(opts.endpoints ? { endpoints: opts.endpoints } : {})
    })
    this.logSources.on('changed', (change) => this.emit('log-sources-changed', change))
    this.poller = new Poller(this.repo, this.signatures, (source) => this.logSources.sourceFor(source))
    this.scheduler = new Scheduler({
      now: () => new Date(),
      listActive: async () => (await this.repo.listActive()).map((a) => ({ id: a.id, intervalMs: a.pipeline.source.intervalMs })),
      runTick: (id) => this.runTick(id),
      onError: (error) => console.error('[scheduler]', error instanceof Error ? error.message : error)
    })
  }

  start(): void {
    this.scheduler.start()
  }

  async stop(): Promise<void> {
    this.scheduler.stop()
    await Promise.all([...this.mcpClients.values()].map((c) => c.close()))
  }

  notifyWake(): void {
    this.scheduler.notifyWake()
  }

  async list(): Promise<PipelineSummary[]> {
    const list = await this.repo.list()
    return list.map((p) => ({ ...p, nextRunAt: p.status === 'active' && p.intervalMs ? this.scheduler.nextRunAt(p.id, p.intervalMs) : null }))
  }

  /** YAML errors, then the source checked against the catalog: the log source exists and the query fits it. */
  validate(yaml: string): PipelineValidation {
    const r = parsePipelineYaml(yaml)
    if (!r.ok) return { ok: false, errors: r.errors }
    const c = this.catalog()
    if (!c.catalog) return { ok: true, errors: [] }
    const errors = checkPipelineSource(r.pipeline, c.catalog)
    return { ok: errors.length === 0, errors }
  }

  async create(yaml: string): Promise<PipelineSummary> {
    const p = await this.repo.create(yaml)
    this.emit('pipelines-changed')
    return p
  }

  async update(id: string, yaml: string): Promise<PipelineSummary> {
    const p = await this.repo.update(id, yaml)
    this.emit('pipelines-changed')
    return p
  }

  async remove(id: string): Promise<void> {
    await this.repo.delete(id)
    this.emit('pipelines-changed')
  }

  async activate(id: string): Promise<void> {
    const c = this.catalog()
    if (c.errors.length) throw new Error(`catalog.yaml: ${c.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`)
    const errors = checkPipelineSource(await this.repo.definition(id), c.catalog ?? emptyCatalog())
    if (errors.length) throw new Error(errors.map((e) => `${e.path}: ${e.message}`).join('; '))
    try {
      await this.poller.activate(id)
    } finally {
      this.emit('pipelines-changed')
      this.emit('signatures-changed')
    }
    await this.scheduler.runNow(id)
  }

  async pause(id: string): Promise<void> {
    await this.repo.setStatus(id, 'paused')
    this.emit('pipelines-changed')
  }

  async runNow(id: string): Promise<void> {
    await this.scheduler.runNow(id)
    this.emit('pipelines-changed')
  }

  ticks(id: string, limit = 20): Promise<TickSummary[]> {
    return this.repo.ticks(id, limit)
  }

  listSignatures(): Promise<SignatureSummary[]> {
    return this.signatures.list({ limit: 300, withHitsSince: new Date(Date.now() - 60 * 60 * 1000) })
  }

  signatureSamples(id: string): Promise<LogEvent[]> {
    return this.signatures.samples(id)
  }

  async setSignatureStatus(id: string, status: SignatureStatus): Promise<void> {
    await this.signatures.setStatus(id, status)
    this.emit('signatures-changed')
  }

  catalog(): { catalog?: Catalog; missing: boolean; errors: { path: string; message: string }[] } {
    const r = loadCatalog(this.opts.catalogPath, this.opts.homeDir)
    return r.ok ? { catalog: r.catalog, missing: r.missing === true, errors: [] } : { missing: false, errors: r.errors }
  }

  /** Validates against the YAML schema and the catalog, then saves a draft. Nothing is saved when it is invalid (story 004). */
  async createFromChat(yaml: string): Promise<PipelineSummary> {
    this.assertValid(yaml)
    return this.create(yaml)
  }

  /** Same checks as createFromChat. An active pipeline is paused first: the engineer reactivates it from the review card. */
  async updateFromChat(id: string, yaml: string): Promise<PipelineSummary> {
    this.assertValid(yaml)
    const current = await this.repo.get(id)
    if (!current) throw new Error(`pipeline not found: ${id}`)
    if (current.status === 'active') await this.repo.setStatus(id, 'paused')
    return this.update(id, yaml)
  }

  /** Reads the pipeline's window and groups it like a tick, writing nothing. No Claude involved (spec 002, D0). */
  async dryRun(id: string, lookbackMs?: number): Promise<DryRunResult> {
    const pipeline = await this.repo.definition(id)
    const result = await this.poller.preview(id, pipeline, new Date(), lookbackMs ?? pipeline.source.lookbackMs)
    this.lastDryRuns.set(id, result)
    this.emit('pipelines-changed')
    return result
  }

  /** What the review card in the chat shows: the summary in plain language, what blocks activation and the last dry run. */
  async review(id: string): Promise<PipelineReview> {
    const pipeline = await this.repo.get(id)
    if (!pipeline) throw new Error(`pipeline not found: ${id}`)
    const parsed = parsePipelineYaml(pipeline.yaml)
    const c = this.catalog()
    const description = parsed.ok
      ? describePipeline(parsed.pipeline, c.catalog ?? emptyCatalog())
      : { lines: [], problems: parsed.errors.map((e) => `${e.path}: ${e.message}`) }
    if (c.errors.length) description.problems.push(`catalog.yaml: ${c.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`)
    return { pipeline, ...description, dryRun: this.lastDryRuns.get(id) ?? null }
  }

  /** The catalog as the chat's Claude sees it: names, descriptions and the state of each log source, never a key. */
  async chatCatalog(): Promise<ChatCatalog> {
    const c = this.catalog()
    const catalog = c.catalog ?? emptyCatalog()
    const views = await this.logSourceViews()
    return {
      ...(c.errors.length ? { errors: c.errors } : {}),
      apps: Object.fromEntries(Object.entries(catalog.apps).map(([k, a]) => [k, { ...(a.description ? { description: a.description } : {}), ...(a.datadogService ? { datadogService: a.datadogService } : {}) }])),
      databases: catalog.databases,
      mcpServers: catalog.mcpServers,
      profiles: catalog.profiles,
      logSources: views.map((v) => ({
        name: v.name,
        provider: v.entry.provider,
        where: v.entry.provider === 'newrelic' ? v.entry.region : v.entry.auth === 'mcp_oauth' ? `MCP sign-in (${v.entry.mcpServer})` : v.entry.site,
        state: v.state,
        ...(v.entry.description ? { description: v.entry.description } : {}),
        pipelines: v.pipelines
      }))
    }
  }

  /** The YAML format for the chat: a JSON Schema of what the engineer writes, and a commented example. */
  chatSchema(): { jsonSchema: unknown; example: string } {
    return { jsonSchema: z.toJSONSchema(pipelineYamlSchema, { io: 'input', unrepresentable: 'any' }), example: PIPELINE_EXAMPLE }
  }

  async isActive(id: string): Promise<boolean> {
    return (await this.repo.get(id))?.status === 'active'
  }

  private assertValid(yaml: string): void {
    const v = this.validate(yaml)
    if (!v.ok) throw new Error(v.errors.map((e) => `${e.path}: ${e.message}`).join('; '))
  }

  /** Which log source each pipeline reads from, by pipeline name. */
  async pipelineSources(): Promise<{ name: string; connection: string }[]> {
    return (await this.repo.list()).flatMap((p) => (p.connection ? [{ name: p.name, connection: p.connection }] : []))
  }

  async logSourceViews(): Promise<LogSourceView[]> {
    return this.logSources.views(await this.pipelineSources())
  }

  /** Tests every log source in the catalog and the implicit ones old-format pipelines use. */
  async checkLogSources(): Promise<void> {
    const implicit = (await this.pipelineSources()).map((p) => p.connection).filter((c) => c.startsWith('mcp:'))
    await this.logSources.checkAll(implicit)
  }

  /** A blocked log source skips the tick without calling the provider (spec 002, section 9). */
  private async runTick(id: string): Promise<void> {
    const pipeline = await this.repo.definition(id).catch(() => undefined)
    if (pipeline && this.logSources.blockedReason(pipeline.source.connection)) return
    try {
      const result: TickResult = await this.poller.tick(id, new Date())
      if (result.created.length > 0 || result.regressions.length > 0) this.emit('new-signatures', { pipelineId: id, ...result })
    } finally {
      this.emit('pipelines-changed')
      this.emit('signatures-changed')
    }
  }

  private mcpClient(server: string): DatadogMcpClient {
    const existing = this.mcpClients.get(server)
    if (existing) return existing
    const location = resolveMcpServer(server, {
      homeDir: this.opts.homeDir,
      projectDir: this.opts.appRoot,
      ...(this.opts.extraMcpConfigPath ? { extraConfigPath: this.opts.extraMcpConfigPath } : {})
    })
    const redirectUrl = `http://127.0.0.1:${this.opts.oauthCallbackPort}/oauth/callback`
    const client = new DatadogMcpClient({
      url: location.url,
      ...(location.headers ? { headers: location.headers } : {}),
      oauth: new DatadogOAuthProvider(this.opts.secrets, { serverUrl: location.url, redirectUrl, openBrowser: this.opts.openBrowser }),
      callbackPort: this.opts.oauthCallbackPort
    })
    this.mcpClients.set(server, client)
    return client
  }
}
