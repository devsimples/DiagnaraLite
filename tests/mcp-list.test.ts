import { describe, expect, it } from 'vitest'
import { parseMcpList } from '../src/main/system/mcp-list'

const OUTPUT = `Checking MCP server health…

claude.ai Datadog: https://mcp.datadoghq.com/v1/mcp - ✔ Connected
datadog: https://mcp.datadoghq.com/api/unstable/mcp-server/mcp (HTTP) - ! Needs authentication
idea: http://127.0.0.1:64342/stream (HTTP) - ✘ Failed to connect — ECONNREFUSED: Unable to connect.
postgres-aaa: npx -y @acme/pg-mcp --url postgres://a - b - ⏸ Pending approval
`

describe('parseMcpList', () => {
  it('reads each server with its status and the tool prefix Claude Code gives it', () => {
    expect(parseMcpList(OUTPUT)).toEqual([
      { name: 'claude.ai Datadog', target: 'https://mcp.datadoghq.com/v1/mcp', toolPrefix: 'mcp__claude_ai_Datadog__', status: 'connected', statusText: 'Connected', source: 'claude.ai' },
      { name: 'datadog', target: 'https://mcp.datadoghq.com/api/unstable/mcp-server/mcp (HTTP)', toolPrefix: 'mcp__datadog__', status: 'needs_auth', statusText: 'Needs authentication', source: 'claude-code' },
      { name: 'idea', target: 'http://127.0.0.1:64342/stream (HTTP)', toolPrefix: 'mcp__idea__', status: 'failed', statusText: 'Failed to connect — ECONNREFUSED: Unable to connect.', source: 'claude-code' },
      { name: 'postgres-aaa', target: 'npx -y @acme/pg-mcp --url postgres://a - b', toolPrefix: 'mcp__postgres-aaa__', status: 'pending_approval', statusText: 'Pending approval', source: 'claude-code' }
    ])
  })
})
