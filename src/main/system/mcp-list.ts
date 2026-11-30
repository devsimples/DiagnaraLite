import type { McpServerInfo } from '@shared/system'
import { toolPrefixOf } from '@shared/catalog'

const STATUS: Record<string, McpServerInfo['status']> = { '✔': 'connected', '!': 'needs_auth', '✘': 'failed', '⏸': 'pending_approval' }

/** Reads the output of `claude mcp list`: one `name: target - <symbol> status` line per server. */
export function parseMcpList(output: string): McpServerInfo[] {
  const servers: McpServerInfo[] = []
  for (const line of output.split('\n')) {
    const match = /^([^:]+): (.+) - (\S) (.+)$/u.exec(line.trim())
    if (!match) continue
    const [, name = '', target = '', symbol = '', statusText = ''] = match
    servers.push({
      name,
      target,
      toolPrefix: toolPrefixOf(name),
      status: STATUS[symbol] ?? 'unknown',
      statusText,
      source: name.startsWith('claude.ai ') ? 'claude.ai' : 'claude-code'
    })
  }
  return servers
}
