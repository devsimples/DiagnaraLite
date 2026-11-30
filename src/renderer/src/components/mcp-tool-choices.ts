import { toolPrefixOf } from '@shared/catalog'
import type { McpServerTools, McpToolInfo } from '@shared/system'

/** A row of the tool picker. `offered` is false for a tool in catalog.yaml that no name of the MCP offers now. */
export interface ToolChoice extends McpToolInfo {
  offered: boolean
}

/** A name of the MCP whose tools are not in the list. */
export interface UnlistedName {
  name: string
  reason: string
}

/** Why a server behind one of the names listed no tools, or undefined when it did. */
function unlistedReason(server: McpServerTools | undefined): string | undefined {
  if (!server) return 'not in the Claude session'
  if (server.status === 'connected') return undefined
  return server.error ? `${server.status}: ${server.error}` : server.status
}

/**
 * The tools to pick from for an MCP available to Lite, from the servers behind each of its names,
 * plus the names that could not list theirs.
 */
export function toolChoices(names: string[], listing: McpServerTools[], allowed: string[] = []): { tools: ToolChoice[]; unlisted: UnlistedName[] } {
  const prefixes = new Set(names.map(toolPrefixOf))
  const byName = new Map<string, ToolChoice>()
  for (const s of listing.filter((s) => prefixes.has(s.toolPrefix))) {
    for (const t of s.tools) if (!byName.has(t.name)) byName.set(t.name, { ...t, offered: true })
  }
  for (const name of allowed) if (!byName.has(name)) byName.set(name, { name, readOnly: false, destructive: false, offered: false })
  const unlisted = names.flatMap((name) => {
    const reason = unlistedReason(listing.find((s) => s.toolPrefix === toolPrefixOf(name)))
    return reason ? [{ name, reason }] : []
  })
  return { tools: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), unlisted }
}
