import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface McpServerLocation {
  url: string
  headers?: Record<string, string>
  scope: 'extra' | 'local' | 'project' | 'user'
}

interface ServerEntry {
  type?: string
  url?: string
  headers?: Record<string, string>
}

const readJson = (path: string): Record<string, unknown> | undefined => {
  if (!existsSync(path)) return undefined
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

const serversIn = (value: unknown): Record<string, ServerEntry> =>
  value && typeof value === 'object' && 'mcpServers' in value ? ((value as { mcpServers: Record<string, ServerEntry> }).mcpServers ?? {}) : {}

/**
 * Finds an HTTP MCP server in the Claude Code config, with the same scope order Claude Code uses:
 * local (`~/.claude.json` projects entry), project (`.mcp.json`), then user (`~/.claude.json`).
 * An extra config file, set by LITE_EXTRA_MCP_CONFIG for local testing, is checked before all of them.
 * Values are kept in memory only (ADR 0003).
 */
export function resolveMcpServer(name: string, where: { homeDir: string; projectDir: string; extraConfigPath?: string }): McpServerLocation {
  const userConfig = readJson(join(where.homeDir, '.claude.json'))
  const projects = (userConfig?.projects ?? {}) as Record<string, unknown>
  const candidates: [McpServerLocation['scope'], ServerEntry | undefined][] = [
    ['extra', where.extraConfigPath ? serversIn(readJson(where.extraConfigPath))[name] : undefined],
    ['local', serversIn(projects[where.projectDir])[name]],
    ['project', serversIn(readJson(join(where.projectDir, '.mcp.json')))[name]],
    ['user', serversIn(userConfig)[name]]
  ]
  for (const [scope, entry] of candidates) {
    if (!entry) continue
    if (!entry.url || (entry.type && entry.type !== 'http')) {
      throw new Error(`MCP server "${name}" is not an HTTP server, so it cannot be polled directly`)
    }
    return { url: entry.url, ...(entry.headers ? { headers: entry.headers } : {}), scope }
  }
  throw new Error(`MCP server "${name}" is not configured in Claude Code`)
}
