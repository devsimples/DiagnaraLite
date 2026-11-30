import type { AiProviderId, ProviderStatus } from './ai-provider'
import type { AccessProfile, McpServerEntry } from './catalog'
import type { LogSourceView } from './log-sources'

export type CheckState = 'pending' | 'ok' | 'error'

export interface Check {
  state: CheckState
  detail: string
}

/** One MCP server Claude sessions load, as `claude mcp list` reports it, or one the Lite adds to every session. */
export interface McpServerInfo {
  /** Name as Claude Code shows it, such as `datadog` or `claude.ai Datadog`. */
  name: string
  /** URL or command. */
  target: string
  /** Start of its tool names, such as `mcp__claude_ai_Datadog__`. */
  toolPrefix: string
  status: 'connected' | 'needs_auth' | 'failed' | 'pending_approval' | 'unknown'
  statusText: string
  /** `claude-code` is the engineer's own config, `claude.ai` a connector of the account, `lite` a server the Lite serves. */
  source: 'claude-code' | 'claude.ai' | 'lite'
}

/** A tool an MCP server offers to the model, with the hints the server gives about it. */
export interface McpToolInfo {
  /** Short name, without the `mcp__<server>__` prefix. */
  name: string
  readOnly: boolean
  destructive: boolean
}

/** One server and its tools, as a Claude session sees them (the `mcp_status` control request). */
export interface McpServerTools {
  name: string
  toolPrefix: string
  /** Claude Code's own status: `connected`, `pending`, `needs-auth`, `failed` or `disabled`. */
  status: string
  error?: string
  /** Empty unless the server is connected. */
  tools: McpToolInfo[]
}

export interface McpToolsListing {
  servers: McpServerTools[]
  /** ISO time of the check. */
  checkedAt: string
}

/** An MCP server available to Lite with none of its names connected. Investigations of pipelines that use it will fail. */
export interface McpAlert {
  /** Key in the catalog's `mcp_servers`. */
  server: string
  profiles: string[]
  detail: string
}

/** A profile with the server names its tools are allowed under. */
export interface AccessProfileView extends AccessProfile {
  name: string
  serverNames: string[]
}

export interface SystemStatus {
  docker: Check
  database: Check
  /**
   * The active AI provider (story 003). `ok` when it can run sessions. `defaultModel` is the `model` in its own settings,
   * used by sessions started without one.
   */
  ai: Check & { provider: AiProviderId; path?: string; version?: string; defaultModel?: string }
  /** Every provider Lite knows, for Settings > AI provider. */
  providers: ProviderStatus[]
  liteMcp: Check
  /** Where pipelines read logs from (Settings > Log sources), with the state of each connection (spec 002). */
  logSources: LogSourceView[]
  catalog: Check
  /** MCP servers Claude sessions load (`claude mcp list` in the app folder), plus the ones the Lite serves. */
  mcpServers: Check & { servers: McpServerInfo[] }
  /** Access profiles from catalog.yaml. */
  profiles: AccessProfileView[]
  /** MCP servers available to Lite (catalog.yaml `mcp_servers`), by key. */
  mcpAvailable: Record<string, McpServerEntry>
  /** Servers available to Lite with no connected name. Shown as a banner and notified when they appear. */
  mcpAlerts: McpAlert[]
  ports: { postgres: number; renderer: number; liteMcp: number; oauthCallback: number }
  appRoot: string
  /** True when the engine can start runs. */
  ready: boolean
}
