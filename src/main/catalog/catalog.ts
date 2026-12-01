import { existsSync, readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import type { Catalog } from '@shared/catalog'
import {
  DATADOG_SITES,
  LOG_SOURCE_NAME,
  LOG_SOURCE_PROVIDERS,
  NEWRELIC_REGIONS,
  type DatadogSite,
  type LogSourceEntry,
  type NewRelicRegion
} from '@shared/log-sources'

const LOG_SOURCE_FIELDS = ['provider', 'auth', 'site', 'mcp_server', 'region', 'account_id', 'description']

/** One `log_sources` entry. Keys never go here: they are stored encrypted on this machine (spec 002, D1). */
const logSourceSchema = z
  .object({
    provider: z.enum(LOG_SOURCE_PROVIDERS),
    auth: z.enum(['api_keys', 'pat', 'mcp_oauth']).optional(),
    site: z.enum(Object.keys(DATADOG_SITES) as [DatadogSite, ...DatadogSite[]]).optional(),
    mcp_server: z.string().min(1).optional(),
    region: z.enum(Object.keys(NEWRELIC_REGIONS) as [NewRelicRegion, ...NewRelicRegion[]]).optional(),
    account_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/, 'use the numeric account ID')]).optional(),
    description: z.string().optional()
  })
  .catchall(z.unknown())
  .superRefine((s, ctx) => {
    for (const key of Object.keys(s)) {
      if (LOG_SOURCE_FIELDS.includes(key)) continue
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: /key|token|secret|password/i.test(key)
          ? 'keys are stored encrypted on this machine, never in catalog.yaml: add them in Settings > Log sources'
          : `unknown field; use ${LOG_SOURCE_FIELDS.join(', ')}`
      })
    }
    if (s.provider === 'newrelic' && s.account_id === undefined) {
      ctx.addIssue({ code: 'custom', path: ['account_id'], message: 'the New Relic account ID is required' })
    }
  })

function toLogSourceEntry(s: z.infer<typeof logSourceSchema>): LogSourceEntry {
  const description = s.description ? { description: s.description } : {}
  if (s.provider === 'newrelic') return { provider: 'newrelic', region: s.region ?? 'US', accountId: Number(s.account_id), ...description }
  if (s.auth === 'mcp_oauth') return { provider: 'datadog', auth: 'mcp_oauth', mcpServer: s.mcp_server ?? 'datadog', ...description }
  if (s.auth === 'pat') return { provider: 'datadog', auth: 'pat', site: s.site ?? 'US1', ...description }
  return { provider: 'datadog', auth: 'api_keys', site: s.site ?? 'US1', ...description }
}

const schema = z.object({
  apps: z
    .record(
      z.string(),
      z.object({
        repo: z.string().min(1),
        datadog_service: z.string().optional(),
        description: z.string().optional()
      })
    )
    .default({}),
  databases: z
    .record(
      z.string(),
      z.object({
        mcp_server: z.string().min(1),
        tools: z.array(z.string()).default([]),
        description: z.string().optional()
      })
    )
    .default({}),
  ticketing: z.record(z.string(), z.object({ mcp_server: z.string().min(1) })).default({}),
  mcp_servers: z
    .record(
      z.string(),
      z.object({
        names: z.array(z.string().min(1)).min(1).optional(),
        description: z.string().optional(),
        tools: z.array(z.string().min(1)).optional()
      })
    )
    .default({}),
  profiles: z
    .record(
      z.string(),
      z.object({
        description: z.string().optional(),
        server: z.string().optional(),
        tools: z.array(z.string().min(1)).default([]),
        skills: z.array(z.string().min(1)).default([]),
        default: z.boolean().default(false)
      })
    )
    .default({}),
  log_sources: z.record(z.string().regex(LOG_SOURCE_NAME, 'use lowercase letters, numbers and dashes'), logSourceSchema).default({})
}).superRefine((c, ctx) => {
  for (const [name, profile] of Object.entries(c.profiles)) {
    if (profile.server !== undefined && !c.mcp_servers[profile.server]) {
      ctx.addIssue({ code: 'custom', path: ['profiles', name, 'server'], message: `'${profile.server}' is not in mcp_servers` })
    }
    if (profile.server === undefined) continue
    profile.tools.forEach((tool, i) => {
      const short = /^mcp__.+?__(.+)$/.exec(tool)?.[1]
      if (short) {
        ctx.addIssue({
          code: 'custom',
          path: ['profiles', name, 'tools', i],
          message: `write only the tool name, like ${short}; Lite adds mcp__<server>__ for each server name`
        })
      }
    })
  }
})

export type CatalogResult =
  | { ok: true; catalog: Catalog; missing?: boolean }
  | { ok: false; errors: { path: string; message: string }[] }

const expandHome = (path: string, home: string) => (path === '~' ? home : path.startsWith('~/') ? `${home}${path.slice(1)}` : path)

/** Parses `catalog.yaml`, which maps the names used in prompts to local repos and MCP servers (spec section 7.1). */
export function parseCatalog(text: string, homeDir: string): CatalogResult {
  let raw: unknown
  try {
    raw = parseYaml(text) ?? {}
  } catch (error) {
    return { ok: false, errors: [{ path: '(yaml)', message: error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error) }] }
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    return { ok: false, errors: result.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message })) }
  }
  const c = result.data
  return {
    ok: true,
    catalog: {
      apps: Object.fromEntries(
        Object.entries(c.apps).map(([name, a]) => [
          name,
          { repo: expandHome(a.repo, homeDir), ...(a.datadog_service ? { datadogService: a.datadog_service } : {}), ...(a.description ? { description: a.description } : {}) }
        ])
      ),
      databases: Object.fromEntries(
        Object.entries(c.databases).map(([name, d]) => [name, { mcpServer: d.mcp_server, tools: d.tools, ...(d.description ? { description: d.description } : {}) }])
      ),
      ticketing: Object.fromEntries(Object.entries(c.ticketing).map(([name, t]) => [name, { mcpServer: t.mcp_server }])),
      mcpServers: Object.fromEntries(
        Object.entries(c.mcp_servers).map(([key, m]) => [key, { names: m.names ?? [key], ...(m.description ? { description: m.description } : {}), ...(m.tools ? { tools: m.tools } : {}) }])
      ),
      profiles: Object.fromEntries(
        Object.entries(c.profiles).map(([key, p]) => [
          key,
          { ...(p.description ? { description: p.description } : {}), ...(p.server ? { server: p.server } : {}), tools: p.tools, skills: p.skills, default: p.default }
        ])
      ),
      logSources: Object.fromEntries(Object.entries(c.log_sources).map(([name, s]) => [name, toLogSourceEntry(s)]))
    }
  }
}

export function loadCatalog(path: string, homeDir: string): CatalogResult {
  if (!existsSync(path)) return { ok: true, catalog: emptyCatalog(), missing: true }
  return parseCatalog(readFileSync(path, 'utf8'), homeDir)
}

export const emptyCatalog = (): Catalog => ({ apps: {}, databases: {}, ticketing: {}, mcpServers: {}, profiles: {}, logSources: {} })
