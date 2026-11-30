import { toolPrefixOf } from '@shared/catalog'
import type { AccessProfileView, McpAlert, McpServerInfo } from '@shared/system'

/** `target` of a server only a session reported, which `claude mcp list` does not show. */
export const REPORTED_BY_SESSION = 'reported by a session'

/**
 * MCP servers available to Lite (catalog `mcp_servers`) with no connected name. The names of one entry are
 * the same MCP, so one connected name is enough. Servers that are not available to Lite never alert.
 */
export function mcpAlerts(servers: McpServerInfo[], available: Record<string, { names: string[] }>, profiles: AccessProfileView[]): McpAlert[] {
  const byPrefix = new Map(servers.map((s) => [s.toolPrefix, s]))
  const alerts: McpAlert[] = []
  for (const [server, { names }] of Object.entries(available)) {
    const found = names.map((n) => ({ name: n, info: byPrefix.get(toolPrefixOf(n)) }))
    if (found.some((f) => f.info?.status === 'connected')) continue
    alerts.push({
      server,
      profiles: profiles.filter((p) => p.server === server).map((p) => p.name),
      detail: found.map((f) => `${f.name}: ${f.info?.statusText ?? 'not found'}`).join('; ')
    })
  }
  return alerts
}

/** Statuses in the `mcp_servers` of a session's init event. `pending` says nothing new, so it is ignored. */
const SESSION_STATUS: Record<string, Pick<McpServerInfo, 'status' | 'statusText'>> = {
  connected: { status: 'connected', statusText: 'Connected' },
  'needs-auth': { status: 'needs_auth', statusText: 'Needs authentication' },
  failed: { status: 'failed', statusText: 'Failed to connect' }
}

/**
 * Applies what a new Claude session reported about its MCP servers. Sessions see servers `claude mcp list`
 * leaves out, such as the ones from plugins, so those are added.
 */
export function withSessionStatuses(servers: McpServerInfo[], reported: { name: string; status: string }[]): McpServerInfo[] {
  const merged = [...servers]
  for (const r of reported) {
    const next = SESSION_STATUS[r.status]
    if (!next || !r.name) continue
    const prefix = toolPrefixOf(r.name)
    const i = merged.findIndex((s) => s.toolPrefix === prefix)
    if (i >= 0) merged[i] = { ...merged[i]!, ...next }
    else merged.push({ name: r.name, target: REPORTED_BY_SESSION, toolPrefix: prefix, source: 'claude-code', ...next })
  }
  return merged
}

/** Alerts for servers that were not alerting before. A server that stays down is reported once. */
export function newAlerts(previous: McpAlert[], current: McpAlert[]): McpAlert[] {
  const before = new Set(previous.map((a) => a.server))
  return current.filter((a) => !before.has(a.server))
}
