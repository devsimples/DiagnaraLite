import { join } from 'node:path'

/** Ports outside the usual ranges so Lite does not collide with other local services. */
export const PORTS = {
  postgres: Number(process.env.LITE_PG_PORT ?? 55437),
  renderer: 51873,
  liteMcp: Number(process.env.LITE_MCP_PORT ?? 47823),
  oauthCallback: Number(process.env.LITE_OAUTH_PORT ?? 47824)
} as const

export function paths(appRoot: string) {
  return {
    appRoot,
    composeFile: join(appRoot, 'docker-compose.yml'),
    migrations: join(appRoot, 'drizzle'),
    /** Maps the app and database names used by pipelines to local repos and MCP servers. Kept by the engineer, outside git. */
    catalog: {
      file: process.env.LITE_CATALOG_FILE ?? join(appRoot, 'catalog.yaml'),
      example: join(appRoot, 'catalog.example.yaml')
    },
    /** App icon for the macOS dock and the window. The original artwork is `resources/logo.png`. */
    icon: join(appRoot, 'resources', 'icon.png'),
    /** Company context kept by the engineer, outside git. CLAUDE.md imports it and investigations get it in the prompt. */
    companyContext: {
      file: process.env.LITE_CONTEXT_FILE ?? join(appRoot, 'CONTEXT.md'),
      example: join(appRoot, 'CONTEXT.example.md')
    }
  }
}

export function databaseUrl(): string {
  return process.env.LITE_DATABASE_URL ?? `postgres://lite:lite@127.0.0.1:${PORTS.postgres}/diagnara_lite`
}

/** An idle session keeps stdin open this long so follow-up messages reuse the process. */
export const IDLE_CLOSE_MS = 10 * 60 * 1000

/** Investigations running at the same time. Each one is a claude process using the engineer's plan. */
export const MAX_CONCURRENT_INVESTIGATIONS = Number(process.env.LITE_MAX_INVESTIGATIONS ?? 2)

/** The queue waits this long after Claude reports that the usage limit was reached. */
export const RATE_LIMIT_PAUSE_MS = 15 * 60 * 1000
/** How often `claude mcp list` runs again, so a server that drops is noticed even when no session starts. */
export const MCP_RECHECK_MS = 10 * 60 * 1000
/** Tool listing for the MCP servers tab: claude.ai connectors join a session about a second after it starts. */
export const MCP_TOOLS_PROBE = { pollMs: 1000, settleMs: 3000, timeoutMs: 60_000 }
