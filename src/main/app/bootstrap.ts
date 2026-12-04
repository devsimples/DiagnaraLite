import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import type { DashboardStats } from '@shared/dashboard'
import type { SignatureSummary } from '@shared/signals'
import { toolPrefixOf } from '@shared/catalog'
import type { McpServerInfo, McpToolsListing, SystemStatus } from '@shared/system'
import { AI_PROVIDERS, AI_PROVIDER_LABELS, pipelineWarnings, type AiProviderId, type ProviderStatus, type ProviderSwitchPreview } from '@shared/ai-provider'
import type { Preferences, PreferencesPatch } from '@shared/preferences'
import { profileViews } from '../access/profiles'
import { PROVIDERS, notReadyReason, providerStatus } from '../providers/registry'
import { IDLE_CLOSE_MS, MAX_CONCURRENT_INVESTIGATIONS, MCP_RECHECK_MS, MCP_TOOLS_PROBE, PORTS, RATE_LIMIT_PAUSE_MS, databaseUrl, paths } from '../config'
import { loadDashboardStats } from '../dashboard/stats'
import { openDatabase, waitForDatabase, type LiteDatabase } from '../db/client'
import { migrateDatabase } from '../db/migrate'
import { Investigator } from '../investigations/investigator'
import { ReviewRepository } from '../reviews/repo'
import { reviewAlert } from '../reviews/alert'
import { Reviewer } from '../reviews/reviewer'
import type { ReviewSummary } from '@shared/reviews'
import { LITE_MCP_NAME, LiteMcpServer, SANDBOX_JIRA_MCP_NAME } from '../mcp/server'
import { parseMcpList } from '../system/mcp-list'
import { probeMcpTools, spawnProbeChannel } from '../system/mcp-tools'
import { REPORTED_BY_SESSION, mcpAlerts, newAlerts, withSessionStatuses } from '../system/mcp-health'
import { PipelineService } from '../pipelines/service'
import { PipelineChatTools } from '../pipelines/chat-tools'
import { SandboxJira } from '../tickets/sandbox-jira'
import { emptyCatalog, loadCatalog } from '../catalog/catalog'
import { readContextFile } from '../context/context-files'
import { sessionPrompt } from './session-prompt'
import type { SecretStore } from '../sources/datadog/oauth'
import type { LogSourceChange } from '../sources/registry'
import { DATADOG_SITES, LOG_SOURCE_STATE_LABELS, isLogSourceDown } from '@shared/log-sources'
import { RunEngine, type ActiveProvider, type SessionMcpMessage } from '../runs/engine'
import { RunRepository } from '../runs/repo'
import { composeUp, detectProgram, dockerServerVersion, listMcpServers, loginShellEnv } from '../system/detect'
import { readDefaultModel } from '../claude/settings'

/** Where Bootstrap reads and saves the engineer's AI provider choice. */
export interface PreferencesAccess {
  get(): Preferences
  update(patch: PreferencesPatch): Preferences
}

/** A problem worth a system notification. */
export interface AppAlert {
  title: string
  body: string
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? ''

/**
 * Brings the local stack up in order: shell env, Claude, Docker, Postgres, migrations, engine.
 * Emits `changed` with a SystemStatus after every step. Holds no Electron imports (ADR 0001).
 */
export class Bootstrap extends EventEmitter {
  status: SystemStatus
  engine?: RunEngine
  pipelines?: PipelineService
  investigator?: Investigator
  reviewer?: Reviewer
  sandboxJira?: SandboxJira
  private db?: LiteDatabase
  private mcp?: LiteMcpServer
  private running?: Promise<void>
  /** Servers from the last `claude mcp list`. The Lite's own servers are added when published. */
  private cliMcpServers: McpServerInfo[] = []
  private listingMcp = false
  /** True once `claude mcp list` or a session reported servers. Before that nothing can be judged down. */
  private hasMcpData = false
  private mcpTimer?: NodeJS.Timeout
  /** Claude Code, when it is the active provider and ready, for `claude mcp list` and the tool listing. */
  private claudeCli?: { path: string; env: NodeJS.ProcessEnv }
  /** Login shell environment, found once per start. */
  private env?: NodeJS.ProcessEnv
  /** Last tool listing, kept until the engineer asks again. */
  private mcpToolsListing?: Promise<McpToolsListing>

  /** Folder where the general chat and the Claude Code probes run, with CLAUDE.md, CONTEXT.md and catalog.yaml. */
  private readonly appRoot: string

  constructor(
    /** Bundled files and the engineer's workspace (see `appLayout`). */
    private readonly layout: { resourcesDir: string; workspaceDir: string },
    /** Writable folder for per-run files such as MCP configs. */
    private readonly dataDir: string,
    /** Things only the Electron edge can provide. */
    private readonly platform: { secrets: SecretStore; openBrowser: (url: string) => void; homeDir: string; preferences: PreferencesAccess }
  ) {
    super()
    this.appRoot = layout.workspaceDir
    const provider = platform.preferences.get().ai.provider
    this.status = {
      docker: { state: 'pending', detail: 'checking' },
      database: { state: 'pending', detail: 'waiting for Docker' },
      ai: { state: 'pending', detail: 'checking', provider },
      providers: AI_PROVIDERS.map((id) => ({ ...providerStatus(PROVIDERS[id], this.commandOf(id), { kind: 'error', detail: 'checking' }, { experimental: false }), state: 'checking' })),
      liteMcp: { state: 'pending', detail: 'waiting' },
      logSources: [],
      catalog: { state: 'pending', detail: 'waiting' },
      mcpServers: { state: 'pending', detail: 'waiting for Claude Code', servers: [] },
      profiles: [],
      mcpAvailable: {},
      mcpAlerts: [],
      ports: { ...PORTS },
      appRoot: this.appRoot,
      ready: false
    }
  }

  dashboardStats(): Promise<DashboardStats> {
    if (!this.db || !this.status.ready) throw new Error('the environment is not ready yet, see Settings')
    return loadDashboardStats(this.db.orm)
  }

  start(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  async close(): Promise<void> {
    clearInterval(this.mcpTimer)
    this.investigator?.stop()
    this.reviewer?.stop()
    this.engine?.shutdown()
    await this.pipelines?.stop()
    await this.mcp?.stop()
    await this.db?.close()
  }

  /** Recomputes the Catalog check in Settings, for example after catalog.yaml is saved in the Company context page. */
  refreshCatalogStatus(): void {
    const c = loadCatalog(paths(this.layout).catalog.file, this.platform.homeDir)
    this.update({
      catalog: !c.ok
        ? { state: 'error', detail: c.errors.map((e) => `${e.path}: ${e.message}`).join('; ') }
        : c.missing
          ? { state: 'ok', detail: 'no catalog.yaml yet (create it in Company context)' }
          : { state: 'ok', detail: `${Object.keys(c.catalog.apps).length} apps, ${Object.keys(c.catalog.databases).length} databases, ${Object.keys(c.catalog.logSources).length} log sources, ${Object.keys(c.catalog.profiles).length} access profiles` },
      profiles: c.ok ? profileViews(c.catalog) : [],
      mcpAvailable: c.ok ? c.catalog.mcpServers : {}
    })
    // Profiles decide which servers matter.
    this.publishMcpServers()
    void this.publishLogSources()
  }

  /**
   * The tools each MCP server offers, as a Lite session sees them. Starts a short `claude -p` that only sends
   * control requests, so it costs no quota. Cached until `refresh`; a failed check is not cached.
   */
  mcpTools(refresh = false): Promise<McpToolsListing> {
    const cli = this.claudeCli
    if (!cli) {
      const why = this.status.ai.provider === 'claude-code' ? 'Claude Code is not ready yet, see Settings, AI provider' : `Tool listing works only with Claude Code for now`
      return Promise.reject(new Error(why))
    }
    if (refresh || !this.mcpToolsListing) {
      const channel = spawnProbeChannel(cli.path, cli.env, this.appRoot, this.liteMcpConfigPaths('tools-probe'))
      const listing = probeMcpTools(channel, MCP_TOOLS_PROBE).then((servers): McpToolsListing => ({ servers, checkedAt: new Date().toISOString() }))
      this.mcpToolsListing = listing
      listing.catch(() => {
        if (this.mcpToolsListing === listing) this.mcpToolsListing = undefined
      })
    }
    return this.mcpToolsListing
  }

  /** A config file with the servers Lite serves, so a session started with it lists their tools too. */
  private liteMcpConfigPaths(name: string): string[] {
    if (!this.mcp) return []
    const mcpDir = join(this.dataDir, 'mcp')
    mkdirSync(mcpDir, { recursive: true })
    const file = join(mcpDir, `${name}.json`)
    writeFileSync(file, JSON.stringify(this.mcp.configFor(), null, 2))
    return [file]
  }

  /** Runs `claude mcp list` in the background. It takes a while, because Claude Code checks every server. */
  private async refreshMcpServers(claudePath: string, env: NodeJS.ProcessEnv): Promise<void> {
    if (this.listingMcp) return
    this.listingMcp = true
    this.publishMcpServers({ state: 'pending', detail: 'checking with claude mcp list' })
    try {
      const listed = parseMcpList(await listMcpServers(claudePath, env, this.appRoot))
      // Servers only sessions report, such as plugin servers, stay until a session says otherwise.
      const sessionOnly = this.cliMcpServers.filter((s) => s.target === REPORTED_BY_SESSION && !listed.some((l) => l.toolPrefix === s.toolPrefix))
      this.cliMcpServers = [...listed, ...sessionOnly]
      this.hasMcpData = true
      const failing = this.cliMcpServers.filter((s) => s.status !== 'connected').length
      this.publishMcpServers({
        state: 'ok',
        detail: `${this.cliMcpServers.length} servers in Claude Code${failing ? `, ${failing} not connected` : ''}`
      })
    } catch (error) {
      this.publishMcpServers({ state: 'error', detail: `claude mcp list: ${message(error)}` })
    } finally {
      this.listingMcp = false
    }
  }

  /** The servers from `claude mcp list` plus the two the Lite serves to every session. */
  private publishMcpServers(check: { state: SystemStatus['mcpServers']['state']; detail: string } = this.status.mcpServers): void {
    const liteUp = this.status.liteMcp.state === 'ok'
    const lite: McpServerInfo[] = [LITE_MCP_NAME, SANDBOX_JIRA_MCP_NAME].map((name) => ({
      name,
      target: this.status.liteMcp.detail,
      toolPrefix: toolPrefixOf(name),
      status: liteUp ? 'connected' : 'unknown',
      statusText: liteUp ? 'Served by Lite' : 'Starts with Lite',
      source: 'lite'
    }))
    const servers = [...this.cliMcpServers, ...lite]
    // No alerts before the first list or session report: an empty list would look like every server is down.
    const alerts = this.hasMcpData ? mcpAlerts(servers, this.status.mcpAvailable, this.status.profiles) : []
    const appeared = newAlerts(this.status.mcpAlerts, alerts)
    this.update({ mcpServers: { state: check.state, detail: check.detail, servers }, mcpAlerts: alerts })
    for (const a of appeared) {
      this.emit('alert', {
        title: `MCP server unavailable: ${a.server}`,
        body: `Investigations of pipelines that use it will fail. ${a.detail}`
      } satisfies AppAlert)
    }
  }

  /** What a new Claude session reported about its MCP servers, the freshest status there is. */
  private applySessionMcp(m: SessionMcpMessage): void {
    const reported = m.servers.filter((s) => s.name !== LITE_MCP_NAME && s.name !== SANDBOX_JIRA_MCP_NAME)
    if (!reported.length) return
    this.cliMcpServers = withSessionStatuses(this.cliMcpServers, reported)
    this.hasMcpData = true
    this.publishMcpServers()
  }

  /** Looks for the provider's program again, for Check again in Settings. The active one is applied right away. */
  async checkProvider(id: AiProviderId): Promise<void> {
    if (!this.env) throw new Error('Lite is still starting, try again in a moment')
    await this.detectProvider(id, this.env)
    if (id === this.status.ai.provider) await this.applyActiveProvider()
  }

  /** Saves the program to run for a provider. An empty value or the default name goes back to the default. */
  async setProviderCommand(id: AiProviderId, command: string): Promise<void> {
    const commands = { ...this.platform.preferences.get().ai.commands }
    const value = command.trim()
    if (!value || value === PROVIDERS[id].defaultCommand) delete commands[id]
    else commands[id] = value
    this.platform.preferences.update({ ai: { commands } })
    await this.checkProvider(id)
  }

  /** What switching to `id` would change, for the confirmation dialog. */
  async switchPreview(id: AiProviderId): Promise<ProviderSwitchPreview> {
    const running = (await this.engine?.runningNames()) ?? []
    const queued = this.db ? await new RunRepository(this.db.orm).countByStatus('investigation', 'queued') : 0
    const active = this.pipelines ? await this.pipelines.repo.listActive() : []
    const warnings = active.flatMap((p) => pipelineWarnings(id, p.pipeline.name, p.pipeline.investigation))
    const notReady = notReadyReason(this.providerStatusOf(id))
    return { provider: id, running, queued, warnings, ...(notReady ? { notReady } : {}) }
  }

  /**
   * Makes `id` the one provider Lite uses. Refused while a turn is running (the preference stays as it was).
   * A provider that is not installed yet can be chosen: nothing starts until it is ready.
   */
  async switchProvider(id: AiProviderId): Promise<void> {
    const target = this.providerStatusOf(id)
    if (!target.selectable) throw new Error(`${target.label} cannot be chosen yet: ${target.detail}`)
    const previous = this.platform.preferences.get().ai.provider
    if (id === previous) return
    this.platform.preferences.update({ ai: { provider: id } })
    try {
      await this.applyActiveProvider()
    } catch (error) {
      this.platform.preferences.update({ ai: { provider: previous } })
      throw error
    }
  }

  private commandOf(id: AiProviderId): string {
    return this.platform.preferences.get().ai.commands[id] ?? PROVIDERS[id].defaultCommand
  }

  private providerStatusOf(id: AiProviderId): ProviderStatus {
    const status = this.status.providers.find((p) => p.id === id)
    if (!status) throw new Error(`unknown AI provider: ${id}`)
    return status
  }

  /** Looks for one provider's program and updates its card in Settings. */
  private async detectProvider(id: AiProviderId, env: NodeJS.ProcessEnv): Promise<void> {
    const command = this.commandOf(id)
    const found = await detectProgram(command, env)
    let status = providerStatus(PROVIDERS[id], command, found, { experimental: process.env.LITE_EXPERIMENTAL_COPILOT === '1' })
    if (id === 'claude-code' && found.kind === 'found') {
      const defaultModel = await readDefaultModel(env, this.platform.homeDir)
      if (defaultModel) status = { ...status, defaultModel }
    }
    this.update({ providers: this.status.providers.map((p) => (p.id === id ? status : p)) })
  }

  /** The provider in the preferences, with a launcher when it is ready. */
  private activeProvider(): ActiveProvider {
    const id = this.platform.preferences.get().ai.provider
    const status = this.providerStatusOf(id)
    const notReady = notReadyReason(status)
    if (notReady || !status.path || !this.env) return { id, notReady: notReady ?? `${AI_PROVIDER_LABELS[id]} is still being checked. See Settings, AI provider.` }
    return { id, launcher: PROVIDERS[id].launcher(status.path, this.env) }
  }

  /** Points the engine, the AI provider check and the MCP listing at the provider in the preferences. Throws when the engine refuses the switch. */
  private async applyActiveProvider(): Promise<void> {
    const active = this.activeProvider()
    await this.engine?.setProvider(active)
    const s = this.providerStatusOf(active.id)
    this.update({
      ai: {
        state: active.launcher ? 'ok' : 'error',
        detail: active.launcher ? s.detail : (active.notReady ?? s.detail),
        provider: active.id,
        ...(s.path ? { path: s.path } : {}),
        ...(s.version ? { version: s.version } : {}),
        ...(s.defaultModel ? { defaultModel: s.defaultModel } : {})
      }
    })
    this.watchMcpServers(active)
  }

  /** `claude mcp list` every few minutes while Claude Code is the active, ready provider. Other providers list nothing yet (story 003, slice D). */
  private watchMcpServers(active: ActiveProvider): void {
    clearInterval(this.mcpTimer)
    this.mcpToolsListing = undefined
    const path = this.providerStatusOf(active.id).path
    const env = this.env
    if (active.id === 'claude-code' && active.launcher && path && env) {
      const wasWatching = this.claudeCli?.path === path
      this.claudeCli = { path, env }
      if (!wasWatching) void this.refreshMcpServers(path, env)
      this.mcpTimer = setInterval(() => void this.refreshMcpServers(path, env), MCP_RECHECK_MS)
      this.mcpTimer.unref()
      return
    }
    this.claudeCli = undefined
    this.cliMcpServers = []
    this.hasMcpData = false
    this.publishMcpServers(
      active.id === 'claude-code' ? { state: 'pending', detail: 'waiting for Claude Code' } : { state: 'ok', detail: 'MCP listing works only with Claude Code for now' }
    )
  }

  private update(patch: Partial<SystemStatus>): void {
    this.status = { ...this.status, ...patch }
    this.emit('changed', this.status)
  }

  private async run(): Promise<void> {
    const p = paths(this.layout)
    this.refreshCatalogStatus()
    const env = await loginShellEnv()
    this.env = env
    await Promise.all(AI_PROVIDERS.map((id) => this.detectProvider(id, env)))
    await this.applyActiveProvider()

    try {
      const version = await dockerServerVersion(env)
      this.update({ docker: { state: 'ok', detail: `Docker ${version}` }, database: { state: 'pending', detail: 'starting the container' } })
    } catch (error) {
      this.update({ docker: { state: 'error', detail: `Docker is not running: ${message(error)}` }, database: { state: 'error', detail: 'needs Docker' } })
      return
    }

    try {
      await composeUp(p.composeFile, env)
      if (!this.db) {
        this.db = openDatabase(databaseUrl())
      }
      await waitForDatabase(this.db)
      await migrateDatabase(this.db, p.migrations)
      this.update({ database: { state: 'ok', detail: `Postgres at 127.0.0.1:${PORTS.postgres}` } })
    } catch (error) {
      this.update({ database: { state: 'error', detail: message(error) } })
      return
    }

    // From here on nothing needs an AI provider: the poll and the board work without one (story 003, G1).
    if (!this.mcp) {
      const jira = new SandboxJira(this.db.orm)
      this.sandboxJira = jira
      const investigator = () => {
        if (!this.investigator) throw new Error('investigations are not ready yet')
        return this.investigator
      }
      const mcp = new LiteMcpServer({
        requestHuman: (runId, question, context) => {
          if (!this.engine) throw new Error('engine not ready')
          return this.engine.requestHuman(runId, question, context)
        },
        signatureSearch: (runId, query) => investigator().signatureSearch(runId, query),
        linkTicket: (runId, input) => investigator().linkTicket(runId, input),
        setSignatureStatus: (runId, input) => investigator().setSignatureStatus(runId, input),
        deleteSignatures: (runId, input) => investigator().deleteSignatures(runId, input),
        jira,
        // Pipeline tools of the general chat (story 004). The MCP server starts before pipelines, so the service is looked up per call.
        pipelines: new PipelineChatTools({
          service: () => {
            if (!this.pipelines) throw new Error('pipelines are not ready yet, see Settings')
            return this.pipelines
          },
          runKind: async (runId) => (runId && this.db ? (await new RunRepository(this.db.orm).get(runId))?.kind : undefined)
        })
      })
      try {
        const { url } = await mcp.start(PORTS.liteMcp)
        this.mcp = mcp
        this.update({ liteMcp: { state: 'ok', detail: url } })
        this.publishMcpServers()
      } catch (error) {
        this.update({ liteMcp: { state: 'error', detail: `port ${PORTS.liteMcp}: ${message(error)}` } })
        return
      }
    }

    if (!this.engine) {
      const repo = new RunRepository(this.db.orm)
      const interrupted = await repo.interruptOrphans()
      if (interrupted > 0) this.emit('log', `${interrupted} runs marked as interrupted`)
      const active = this.activeProvider()
      this.engine = new RunEngine(repo, active.launcher, {
        defaultCwd: this.appRoot,
        idleCloseMs: IDLE_CLOSE_MS,
        provider: active.id,
        sessionExtras: (runId, cwd) => this.sessionExtras(runId, cwd)
      })
      await this.engine.setProvider(active)
      this.engine.on('session-mcp', (m: SessionMcpMessage) => this.applySessionMcp(m))
      this.engine.on('run-deleted', (m: { runId: string }) => {
        rmSync(join(this.dataDir, 'mcp', `${m.runId}.json`), { force: true })
        rmSync(join(this.dataDir, 'prompts', `${m.runId}.md`), { force: true })
      })
      this.emit('engine', this.engine)
    }
    this.update({ ready: true })
    this.startPipelines(p.catalog.file)
  }

  private startPipelines(catalogPath: string): void {
    if (this.pipelines) {
      void this.pipelines.checkLogSources().then(() => this.publishLogSources())
      return
    }
    if (!this.db) return
    const pipelines = new PipelineService({
      orm: this.db.orm,
      secrets: this.platform.secrets,
      homeDir: this.platform.homeDir,
      appRoot: this.appRoot,
      catalogPath,
      oauthCallbackPort: PORTS.oauthCallback,
      openBrowser: this.platform.openBrowser,
      ...(process.env.LITE_EXTRA_MCP_CONFIG ? { extraMcpConfigPath: process.env.LITE_EXTRA_MCP_CONFIG } : {}),
      endpoints: {
        ...(process.env.LITE_DATADOG_API_URL ? { datadogApiUrl: process.env.LITE_DATADOG_API_URL } : {}),
        ...(process.env.LITE_NEWRELIC_GRAPHQL_URL ? { newRelicGraphqlUrl: process.env.LITE_NEWRELIC_GRAPHQL_URL } : {})
      }
    })
    this.pipelines = pipelines
    pipelines.on('log-sources-changed', (change: LogSourceChange) => void this.onLogSourceChange(change))
    // Ticks update the last successful poll and the pipelines that use each source.
    pipelines.on('pipelines-changed', () => void this.publishLogSources())

    this.refreshCatalogStatus()
    this.emit('pipelines', pipelines)
    this.startInvestigator(pipelines)
    pipelines.start()
    void pipelines.checkLogSources().then(() => this.publishLogSources())
  }

  /** Recomputes the Log sources tab, for example after one is saved or removed. */
  async publishLogSources(): Promise<void> {
    if (!this.pipelines) return
    try {
      this.update({ logSources: await this.pipelines.logSourceViews() })
    } catch (error) {
      this.emit('log', `log sources: ${message(error)}`)
    }
  }

  /** One notification when a log source that pipelines use goes down, not one per tick (spec 002, section 9). */
  private async onLogSourceChange(change: LogSourceChange): Promise<void> {
    await this.publishLogSources()
    if (!isLogSourceDown(change.state) || (change.previous && isLogSourceDown(change.previous))) return
    const view = this.status.logSources.find((v) => v.name === change.name)
    if (!view?.pipelines.length) return
    this.emit('alert', {
      title: `Pipelines cannot read logs from ${change.name}`,
      body: `${LOG_SOURCE_STATE_LABELS[change.state]}. ${change.detail ?? ''} See Settings > Log sources.`.trim()
    } satisfies AppAlert)
  }

  /** New signatures from each tick become investigation runs (slice 5). */
  private startInvestigator(pipelines: PipelineService): void {
    if (this.investigator || !this.engine || !this.db) return
    const investigator = new Investigator({
      runs: new RunRepository(this.db.orm),
      engine: this.engine,
      pipelines: pipelines.repo,
      signatures: pipelines.signatures,
      catalog: () => {
        const c = pipelines.catalog()
        if (c.errors.length) throw new Error(`catalog.yaml: ${c.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`)
        return c.catalog ?? emptyCatalog()
      },
      appRoot: this.appRoot,
      maxConcurrent: MAX_CONCURRENT_INVESTIGATIONS,
      rateLimitPauseMs: RATE_LIMIT_PAUSE_MS
    })
    this.investigator = investigator
    pipelines.on('new-signatures', (r: { pipelineId: string; created: SignatureSummary[]; regressions: SignatureSummary[] }) => {
      void investigator.enqueue(r.pipelineId, [...r.created, ...r.regressions]).catch((error: unknown) => this.emit('log', `enqueue failed: ${message(error)}`))
    })
    investigator.on('signatures-changed', () => pipelines.emit('signatures-changed'))
    investigator.on('pipelines-changed', () => pipelines.emit('pipelines-changed'))
    investigator.on('error-log', (error: unknown) => this.emit('log', `investigator: ${message(error)}`))
    this.emit('investigator', investigator)
    investigator.start()
    this.startReviewer(pipelines)
  }

  /** Scheduled reviews of `kind: review` pipelines (ADR 0011). Their pre-check reads the log source API, never Claude. */
  private startReviewer(pipelines: PipelineService): void {
    if (this.reviewer || !this.engine || !this.db) return
    const reviewer = new Reviewer({
      pipelines: pipelines.repo,
      reviews: new ReviewRepository(this.db.orm),
      signatures: pipelines.signatures,
      runs: new RunRepository(this.db.orm),
      engine: this.engine,
      catalog: () => {
        const c = pipelines.catalog()
        if (c.errors.length) throw new Error(`catalog.yaml: ${c.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`)
        return c.catalog ?? emptyCatalog()
      },
      precheckApi: (connection) => pipelines.logSources.metricsApi(connection),
      dashboardUrl: (connection, id) => {
        const entry = pipelines.catalog().catalog?.logSources[connection]
        return entry?.provider === 'datadog' && entry.auth !== 'mcp_oauth' ? `https://${DATADOG_SITES[entry.site].appHost}/dashboard/${encodeURIComponent(id)}` : null
      },
      appRoot: this.appRoot,
      reviewsDir: join(this.dataDir, 'reviews')
    })
    this.reviewer = reviewer
    pipelines.attachReviews({ runNow: (id) => reviewer.runNow(id), dryRun: (id) => reviewer.dryRun(id), nextRunAt: (schedule) => reviewer.nextRunAt(schedule) })
    reviewer.on('signatures-changed', () => pipelines.emit('signatures-changed'))
    reviewer.on('reviews-changed', () => pipelines.emit('pipelines-changed'))
    reviewer.on('error-log', (error: unknown) => this.emit('log', `reviewer: ${message(error)}`))
    reviewer.on('review-finished', (r: ReviewSummary) => {
      const alert = reviewAlert(r)
      if (alert) this.emit('alert', alert)
    })
    this.emit('reviewer', reviewer)
    reviewer.start()
  }

  /**
   * Flags every Lite session gets: the Lite MCP bound to this run, its tools pre-approved, and the session rules.
   * Sessions outside the app folder, such as investigations in a repo, also get CONTEXT.md, which CLAUDE.md
   * only imports for sessions in the app folder.
   */
  private sessionExtras(runId: string, cwd: string) {
    const mcp = this.mcp
    if (!mcp) return {}
    const mcpDir = join(this.dataDir, 'mcp')
    mkdirSync(mcpDir, { recursive: true })
    const mcpFile = join(mcpDir, `${runId}.json`)
    writeFileSync(mcpFile, JSON.stringify(mcp.configFor(runId), null, 2))

    const context = readContextFile(paths(this.layout).companyContext)
    const promptDir = join(this.dataDir, 'prompts')
    mkdirSync(promptDir, { recursive: true })
    const promptFile = join(promptDir, `${runId}.md`)
    writeFileSync(
      promptFile,
      sessionPrompt({
        rules: readFileSync(paths(this.layout).sessionRules, 'utf8'),
        ...(context.exists ? { companyContext: context.content } : {}),
        insideAppRoot: resolve(cwd) === resolve(this.appRoot)
      })
    )
    return {
      mcpConfigPaths: [mcpFile],
      allowedTools: [`mcp__${LITE_MCP_NAME}__*`],
      appendSystemPromptFile: promptFile
    }
  }
}
