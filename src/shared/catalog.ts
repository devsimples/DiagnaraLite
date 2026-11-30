import type { LogSourceEntry } from './log-sources'

export interface Catalog {
  apps: Record<string, { repo: string; datadogService?: string; description?: string }>
  databases: Record<string, { mcpServer: string; tools: string[]; description?: string }>
  ticketing: Record<string, { mcpServer: string }>
  /** MCP servers available to Lite. Pipelines pick them in `access.mcp`. */
  mcpServers: Record<string, McpServerEntry>
  profiles: Record<string, AccessProfile>
  /** Where pipelines read logs from, by name (spec 002). Keys are stored apart, encrypted. */
  logSources: Record<string, LogSourceEntry>
}

/** An MCP server available to Lite. */
export interface McpServerEntry {
  /** Every name the same MCP has here, such as `datadog` and the claude.ai connector `claude.ai Datadog`. */
  names: string[]
  description?: string
  /** Short tool names investigations may use. Without it, every tool of the server. */
  tools?: string[]
}

/** A named set of tools and skills that pipelines pick in `access.profiles`. */
export interface AccessProfile {
  description?: string
  /** Key in `mcpServers`. Its tools are short names, prefixed with `mcp__<name>__` for each server name. */
  server?: string
  tools: string[]
  skills: string[]
  /** Applies to every investigation, without being listed in the pipeline. */
  default: boolean
}

/** Claude Code turns a server name into a tool prefix by replacing anything outside [A-Za-z0-9_-] with `_`. */
export const toolPrefixOf = (serverName: string) => `mcp__${serverName.replace(/[^A-Za-z0-9_-]/g, '_')}__`
