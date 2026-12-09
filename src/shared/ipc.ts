import type { AiProviderId, ProviderSwitchPreview } from './ai-provider'
import type { Catalog } from './catalog'
import type { ContextFile, ContextFileId, ContextProblem } from './context'
import type { DashboardStats } from './dashboard'
import type { LogSourceInput, LogSourceTestResult } from './log-sources'
import type { DryRunResult, PipelineReview, PipelineSummary, PipelineValidation, TickSummary } from './pipelines'
import type { Preferences, PreferencesPatch } from './preferences'
import type { ReviewSummary } from './reviews'
import type { RunEventRecord, RunSummary, StartRunInput } from './runs'
import type { LogEvent, SignatureStatus, SignatureSummary } from './signals'
import type { McpToolsListing, SystemStatus } from './system'
import type { SandboxIssue } from './tickets'

/**
 * Bump when LiteApi changes. In `npm run dev` the renderer reloads on its own but the preload does not,
 * so the renderer compares this with the preload's copy and asks for a restart instead of failing.
 */
export const API_VERSION = 15

/** Channel names shared by main and preload so they cannot drift. */
export const IPC = {
  system: {
    status: 'system:status',
    retry: 'system:retry',
    mcpTools: 'system:mcp-tools',
    changed: 'system:changed'
  },
  runs: {
    list: 'runs:list',
    get: 'runs:get',
    events: 'runs:events',
    startChat: 'runs:start-chat',
    send: 'runs:send',
    interrupt: 'runs:interrupt',
    rename: 'runs:rename',
    allowAndResume: 'runs:allow-and-resume',
    remove: 'runs:remove',
    removeFinishedBefore: 'runs:remove-finished-before',
    removeMany: 'runs:remove-many',
    deleted: 'runs:deleted',
    updated: 'runs:updated',
    event: 'runs:event',
    focus: 'runs:focus'
  },
  pipelines: {
    list: 'pipelines:list',
    validate: 'pipelines:validate',
    create: 'pipelines:create',
    update: 'pipelines:update',
    remove: 'pipelines:remove',
    rename: 'pipelines:rename',
    activate: 'pipelines:activate',
    pause: 'pipelines:pause',
    runNow: 'pipelines:run-now',
    ticks: 'pipelines:ticks',
    catalog: 'pipelines:catalog',
    review: 'pipelines:review',
    dryRun: 'pipelines:dry-run',
    changed: 'pipelines:changed'
  },
  signatures: {
    list: 'signatures:list',
    samples: 'signatures:samples',
    setStatus: 'signatures:set-status',
    investigate: 'signatures:investigate',
    chat: 'signatures:chat',
    changed: 'signatures:changed'
  },
  logSources: {
    test: 'log-sources:test',
    testInput: 'log-sources:test-input',
    save: 'log-sources:save',
    remove: 'log-sources:remove',
    signIn: 'log-sources:sign-in'
  },
  dashboard: {
    stats: 'dashboard:stats'
  },
  reviews: {
    list: 'reviews:list',
    get: 'reviews:get',
    changed: 'reviews:changed'
  },
  tickets: {
    get: 'tickets:get'
  },
  context: {
    get: 'context:get',
    validate: 'context:validate',
    save: 'context:save',
    mcpAvailable: 'context:mcp-available',
    mcpTools: 'context:mcp-tools'
  },
  ai: {
    check: 'ai:check',
    setCommand: 'ai:set-command',
    switchPreview: 'ai:switch-preview',
    switch: 'ai:switch'
  },
  preferences: {
    get: 'preferences:get',
    update: 'preferences:update',
    sounds: 'preferences:sounds',
    testSound: 'preferences:test-sound'
  }
} as const

export type Unsubscribe = () => void

export interface LiveRunEvent {
  runId: string
  seq: number
  payload: unknown
}

/** The `window.lite` API. One property per domain, each implemented by a bridge in the preload. Bump API_VERSION on changes. */
export interface LiteApi {
  apiVersion: number
  system: {
    status(): Promise<SystemStatus>
    retry(): Promise<SystemStatus>
    /** The tools each MCP server offers to a Lite session. Takes a few seconds the first time; `refresh` checks again. */
    mcpTools(refresh?: boolean): Promise<McpToolsListing>
    onChanged(cb: (status: SystemStatus) => void): Unsubscribe
  }
  runs: {
    list(): Promise<RunSummary[]>
    get(id: string): Promise<RunSummary | null>
    events(id: string, afterSeq?: number): Promise<RunEventRecord[]>
    startChat(input: StartRunInput): Promise<RunSummary>
    send(id: string, text: string): Promise<void>
    interrupt(id: string): Promise<void>
    /** Changes the name shown in Lite. Fails on an empty name. */
    rename(id: string, name: string): Promise<void>
    /** Adds the denied tool to the pipeline and the run, then resumes the session (spec D6). */
    allowAndResume(id: string, tool: string): Promise<void>
    /** Deletes the run from Lite. Fails while a turn is running. */
    remove(id: string): Promise<void>
    /** Deletes finished runs older than the given number of days. Returns how many. */
    removeFinishedBefore(days: number): Promise<number>
    /** Deletes the given runs. Runs in the middle of a turn are skipped. */
    removeMany(ids: string[]): Promise<{ removed: number; skipped: number }>
    onDeleted(cb: (runId: string) => void): Unsubscribe
    onUpdated(cb: (run: RunSummary) => void): Unsubscribe
    onEvent(cb: (event: LiveRunEvent) => void): Unsubscribe
    /** Main asks the UI to open a run, for example after a notification click. */
    onFocus(cb: (runId: string) => void): Unsubscribe
  }
  pipelines: {
    list(): Promise<PipelineSummary[]>
    validate(yaml: string): Promise<PipelineValidation>
    create(yaml: string): Promise<PipelineSummary>
    update(id: string, yaml: string): Promise<PipelineSummary>
    remove(id: string): Promise<void>
    /** Changes only `name` in the YAML; an active pipeline keeps running. Fails on an invalid or taken name. */
    rename(id: string, name: string): Promise<PipelineSummary>
    activate(id: string): Promise<void>
    pause(id: string): Promise<void>
    runNow(id: string): Promise<void>
    ticks(id: string): Promise<TickSummary[]>
    catalog(): Promise<{ catalog?: Catalog; missing: boolean; errors: { path: string; message: string }[] }>
    /** The review card of the chat (story 004): plain-language summary, what blocks activation and the last dry run. */
    review(id: string): Promise<PipelineReview>
    /** Reads the pipeline window and groups it like a tick, writing nothing and without Claude. */
    dryRun(id: string): Promise<DryRunResult>
    onChanged(cb: () => void): Unsubscribe
  }
  signatures: {
    list(): Promise<SignatureSummary[]>
    samples(id: string): Promise<LogEvent[]>
    setStatus(id: string, status: SignatureStatus): Promise<void>
    /** Queues an investigation now. Returns the run id, or the open run that already covers it. */
    investigate(id: string): Promise<string>
    /** Starts a guided chat seeded with the card's facts. The card stays where it is. */
    chat(id: string): Promise<RunSummary>
    onChanged(cb: () => void): Unsubscribe
  }
  /** Settings > Log sources (spec 002). The list itself comes in SystemStatus.logSources. Keys go in, never out. */
  logSources: {
    /** Tests a saved log source and records the result. */
    test(name: string): Promise<LogSourceTestResult>
    /** Tests what a form holds without saving. Empty key fields use the stored keys of the same name. */
    testInput(input: LogSourceInput): Promise<LogSourceTestResult>
    /** Writes the entry to catalog.yaml and stores the keys given. `isNew` refuses a name that already exists. */
    save(input: LogSourceInput, isNew: boolean): Promise<void>
    /** Fails while a pipeline uses it. Deletes the entry and its keys. */
    remove(name: string): Promise<void>
    /** Signs in through the Datadog MCP server, for `auth: mcp_oauth` sources. */
    signIn(name: string): Promise<void>
  }
  dashboard: {
    /** Counts for the home dashboard. Refresh on the pipelines, signatures and runs change events. */
    stats(): Promise<DashboardStats>
  }
  /** Scheduled reviews of `kind: review` pipelines (ADR 0011). Started from the Pipelines page or by their schedule. */
  reviews: {
    /** Most recent first; only one pipeline's when `pipelineId` is given. Empty until the environment is ready. */
    list(pipelineId?: string): Promise<ReviewSummary[]>
    get(id: string): Promise<ReviewSummary | null>
    onChanged(cb: () => void): Unsubscribe
  }
  tickets: {
    /** A ticket from the local sandbox Jira (ADR 0008). */
    get(key: string): Promise<SandboxIssue | null>
  }
  context: {
    /** CONTEXT.md or catalog.yaml, or its example when it does not exist yet. Works before Docker and the database are up. */
    get(id: ContextFileId): Promise<ContextFile>
    /** What would stop `save`, without saving. Empty when the content is fine. */
    validate(id: ContextFileId, content: string): Promise<ContextProblem[]>
    /** Fails when the content is invalid, or with a conflict message when the file changed on disk after `expectedVersion` was read. */
    save(id: ContextFileId, content: string, expectedVersion: string | null): Promise<ContextFile>
    /** Makes an MCP server, by its Claude Code name, available to Lite or not, in catalog.yaml. `sameAs` adds it as another name of an available server. */
    setMcpAvailable(change: { name: string; available: boolean; sameAs?: string }): Promise<void>
    /** Limits an available MCP server to these tools. An empty list allows every tool. */
    setMcpTools(key: string, tools: string[]): Promise<void>
  }
  /** Settings > AI provider (story 003). The cards come in SystemStatus.providers and the active one in SystemStatus.ai. */
  ai: {
    /** Looks for the provider's program again. */
    check(id: AiProviderId): Promise<void>
    /** Saves the program to run. Empty goes back to the default name. Fails for arguments or relative paths. */
    setCommand(id: AiProviderId, command: string): Promise<void>
    /** What switching would change, for the confirmation dialog. */
    switchPreview(id: AiProviderId): Promise<ProviderSwitchPreview>
    /** Makes it the one provider Lite uses. Fails while a turn is running. */
    switch(id: AiProviderId): Promise<void>
  }
  preferences: {
    get(): Promise<Preferences>
    update(patch: PreferencesPatch): Promise<Preferences>
    /** macOS system sounds the error alert can play. */
    sounds(): Promise<string[]>
    /** Plays the sound now, whether the alert is on or off. */
    testSound(sound: string): Promise<void>
  }
}
