import { describe, expect, it } from 'vitest'
import type { McpServerTools } from '@shared/system'
import { toolChoices } from '../src/renderer/src/components/mcp-tool-choices'

const tool = (name: string, readOnly = true, destructive = false) => ({ name, readOnly, destructive })
const server = (name: string, prefix: string, tools: ReturnType<typeof tool>[], status = 'connected'): McpServerTools => ({ name, toolPrefix: prefix, status, tools })

describe('toolChoices', () => {
  it('joins the tools of every name of the MCP, once each, sorted by name', () => {
    const listing = [
      server('claude.ai Datadog', 'mcp__claude_ai_Datadog__', [tool('search_datadog_logs'), tool('create_datadog_case', false)]),
      server('datadog', 'mcp__datadog__', [tool('search_datadog_logs'), tool('get_datadog_trace')]),
      server('idea', 'mcp__idea__', [tool('open_file')])
    ]
    expect(toolChoices(['datadog', 'claude.ai Datadog'], listing).tools).toEqual([
      { ...tool('create_datadog_case', false), offered: true },
      { ...tool('get_datadog_trace'), offered: true },
      { ...tool('search_datadog_logs'), offered: true }
    ])
  })

  it('keeps tools from catalog.yaml that no server offers now, so saving does not drop them silently', () => {
    const listing = [server('datadog', 'mcp__datadog__', [tool('search_datadog_logs')])]
    expect(toolChoices(['datadog'], listing, ['search_datadog_logs', 'old_tool']).tools).toEqual([
      { name: 'old_tool', readOnly: false, destructive: false, offered: false },
      { ...tool('search_datadog_logs'), offered: true }
    ])
  })

  it('says which names of the MCP could not list tools, and why', () => {
    const listing = [
      server('claude.ai Datadog', 'mcp__claude_ai_Datadog__', [tool('search_datadog_logs')]),
      { ...server('datadog', 'mcp__datadog__', [], 'failed'), error: 'ECONNREFUSED' }
    ]
    expect(toolChoices(['datadog', 'claude.ai Datadog', 'datadog-eu'], listing).unlisted).toEqual([
      { name: 'datadog', reason: 'failed: ECONNREFUSED' },
      { name: 'datadog-eu', reason: 'not in the Claude session' }
    ])
  })
})
