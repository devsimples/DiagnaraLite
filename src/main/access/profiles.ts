import { toolPrefixOf, type Catalog } from '@shared/catalog'
import type { AccessProfileView } from '@shared/system'

/** Default profiles first, in catalog order, then the ones the pipeline picks. */
function appliedProfiles(catalog: Catalog, picked: string[]): string[] {
  const defaults = Object.entries(catalog.profiles)
    .filter(([, p]) => p.default)
    .map(([name]) => name)
  return [...new Set([...defaults, ...picked])]
}

export type AccessResult =
  | {
      ok: true
      /** Permission rules for `--allowedTools`: the MCP servers, each profile's tools, then the pipeline's own `access.tools`. */
      allowedTools: string[]
      /** Skills of the applied profiles. */
      skills: string[]
      /** The MCP servers the pipeline picked, for the session prompt. */
      mcp: { key: string; description?: string; tools?: string[] }[]
      profiles: { name: string; description?: string }[]
    }
  | { ok: false; error: string }

export type ResolvedAccess = Extract<AccessResult, { ok: true }>

/** One rule per server name: the listed tools, or the whole server when the entry has no tool list. */
const serverRules = (names: string[], tools: string[]) => names.flatMap((n) => tools.map((t) => `${toolPrefixOf(n)}${t}`))

export function resolveAccess(catalog: Catalog, access: { mcp: string[]; profiles: string[]; tools: string[] }): AccessResult {
  const rules: string[] = []
  const skills: string[] = []
  const profiles: { name: string; description?: string }[] = []
  const mcp: ResolvedAccess['mcp'] = []
  for (const key of access.mcp) {
    const server = catalog.mcpServers[key]
    if (!server) return { ok: false, error: `access.mcp: '${key}' is not available to Lite. Turn it on in Settings, MCP servers.` }
    rules.push(...serverRules(server.names, server.tools ?? ['*']))
    mcp.push({ key, ...(server.description ? { description: server.description } : {}), ...(server.tools ? { tools: server.tools } : {}) })
  }
  for (const name of appliedProfiles(catalog, access.profiles)) {
    const profile = catalog.profiles[name]
    if (!profile) return { ok: false, error: `access.profiles: '${name}' is not in catalog.yaml` }
    profiles.push({ name, ...(profile.description ? { description: profile.description } : {}) })
    skills.push(...profile.skills)
    const serverNames = profile.server ? (catalog.mcpServers[profile.server]?.names ?? []) : undefined
    for (const tool of profile.tools) {
      if (serverNames) rules.push(...serverNames.map((s) => `${toolPrefixOf(s)}${tool}`))
      else rules.push(tool)
    }
  }
  return { ok: true, allowedTools: [...new Set([...rules, ...access.tools])], skills: [...new Set(skills)], mcp, profiles }
}

/** The catalog's profiles for the Settings page, each with the server names its tools are allowed under. */
export function profileViews(catalog: Catalog): AccessProfileView[] {
  return Object.entries(catalog.profiles).map(([name, profile]) => ({
    name,
    ...profile,
    serverNames: profile.server ? (catalog.mcpServers[profile.server]?.names ?? []) : []
  }))
}
