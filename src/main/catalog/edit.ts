import { isMap, parseDocument, type Document } from 'yaml'
import { toolPrefixOf } from '@shared/catalog'
import type { LogSourceEntry } from '@shared/log-sources'

/** Names of an `mcp_servers` entry. Without `names` the key is the only one. */
const namesOf = (doc: Document, key: string): string[] =>
  (doc.getIn(['mcp_servers', key, 'names']) as { toJSON(): string[] } | undefined)?.toJSON() ?? [key]

/** The `mcp_servers` entry that has this Claude Code name. Names compare the way Claude Code builds tool prefixes. */
function entryOf(doc: Document, name: string): { key: string; names: string[] } | undefined {
  const servers = doc.getIn(['mcp_servers'])
  if (!isMap(servers)) return undefined
  for (const item of servers.items) {
    const key = String((item.key as { value?: unknown })?.value ?? item.key)
    const names = namesOf(doc, key)
    if (names.some((n) => toolPrefixOf(n) === toolPrefixOf(name))) return { key, names }
  }
  return undefined
}

export type CatalogEdit = { ok: true; yaml: string } | { ok: false; error: string }

/** `claude.ai GitHub` becomes `github`: the key pipelines write in `access.mcp`. */
const keyFor = (name: string) =>
  name
    .replace(/^claude\.ai\s+/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'mcp'

/**
 * Makes an MCP server, by its Claude Code name, available to Lite or not, in the text of catalog.yaml.
 * Comments and the rest of the file stay as the engineer wrote them.
 */
export function setMcpAvailable(yaml: string, change: { name: string; available: boolean; sameAs?: string }): CatalogEdit {
  const doc = parseDocument(yaml)
  if (!change.available) {
    const entry = entryOf(doc, change.name)
    if (!entry) return { ok: true, yaml }
    const rest = entry.names.filter((n) => toolPrefixOf(n) !== toolPrefixOf(change.name))
    if (rest.length) doc.setIn(['mcp_servers', entry.key, 'names'], doc.createNode(rest, { flow: true }))
    else doc.deleteIn(['mcp_servers', entry.key])
    return { ok: true, yaml: doc.toString() }
  }
  if (change.sameAs) {
    doc.setIn(['mcp_servers', change.sameAs, 'names'], doc.createNode([...namesOf(doc, change.sameAs), change.name], { flow: true }))
  } else {
    doc.setIn(['mcp_servers', keyFor(change.name)], doc.createNode({ names: [change.name] }))
  }
  return { ok: true, yaml: doc.toString() }
}

/** The `log_sources` entry as written in catalog.yaml. */
function logSourceYaml(entry: LogSourceEntry): Record<string, unknown> {
  const description = entry.description ? { description: entry.description } : {}
  if (entry.provider === 'newrelic') return { provider: 'newrelic', region: entry.region, account_id: entry.accountId, ...description }
  if (entry.auth === 'mcp_oauth') return { provider: 'datadog', auth: 'mcp_oauth', mcp_server: entry.mcpServer, ...description }
  if (entry.auth === 'pat') return { provider: 'datadog', auth: 'pat', site: entry.site, ...description }
  return { provider: 'datadog', auth: 'api_keys', site: entry.site, ...description }
}

/** Adds or replaces a log source in the text of catalog.yaml, keeping comments. Keys never go here (spec 002, D1). */
export function setLogSource(yaml: string, name: string, entry: LogSourceEntry): string {
  const doc = parseDocument(yaml)
  doc.setIn(['log_sources', name], doc.createNode(logSourceYaml(entry)))
  return doc.toString()
}

export function removeLogSource(yaml: string, name: string): string {
  const doc = parseDocument(yaml)
  doc.deleteIn(['log_sources', name])
  return doc.toString()
}

/** Limits an available server to these short tool names. An empty list lifts the limit: every tool. */
export function setMcpTools(yaml: string, key: string, tools: string[]): string {
  const doc = parseDocument(yaml)
  if (tools.length) doc.setIn(['mcp_servers', key, 'tools'], doc.createNode(tools))
  else doc.deleteIn(['mcp_servers', key, 'tools'])
  return doc.toString()
}
