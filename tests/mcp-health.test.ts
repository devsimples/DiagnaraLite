import { describe, expect, it } from 'vitest'
import { toolPrefixOf } from '@shared/catalog'
import type { AccessProfileView, McpServerInfo } from '@shared/system'
import { mcpAlerts, newAlerts, withSessionStatuses } from '../src/main/system/mcp-health'

const server = (name: string, status: McpServerInfo['status'], statusText = status as string): McpServerInfo => ({
  name,
  target: 'https://example',
  toolPrefix: toolPrefixOf(name),
  status,
  statusText,
  source: 'claude-code'
})

const datadogRead: AccessProfileView = {
  name: 'datadog-read',
  server: 'datadog',
  serverNames: ['datadog', 'claude.ai Datadog'],
  tools: ['search_datadog_logs'],
  skills: [],
  default: true
}

describe('withSessionStatuses', () => {
  it('updates servers with what a new session reported and adds the ones only sessions see', () => {
    const listed = [server('datadog', 'connected', 'Connected'), server('idea', 'failed', 'Failed to connect'), server('claude.ai Datadog', 'connected', 'Connected')]
    const merged = withSessionStatuses(listed, [
      { name: 'datadog', status: 'needs-auth' },
      { name: 'idea', status: 'connected' },
      { name: 'claude.ai Datadog', status: 'pending' },
      { name: 'plugin:gitlab:gitlab', status: 'failed' }
    ])
    expect(merged.map((s) => [s.name, s.status, s.statusText])).toEqual([
      ['datadog', 'needs_auth', 'Needs authentication'],
      ['idea', 'connected', 'Connected'],
      ['claude.ai Datadog', 'connected', 'Connected'],
      ['plugin:gitlab:gitlab', 'failed', 'Failed to connect']
    ])
    expect(merged[3]).toMatchObject({ toolPrefix: 'mcp__plugin_gitlab_gitlab__', source: 'claude-code' })
  })
})

describe('mcpAlerts', () => {
  const available = { datadog: { names: ['datadog', 'claude.ai Datadog'] }, github: { names: ['claude.ai GitHub'] } }

  it('alerts when no name of a server available to Lite is connected, with the profiles that use it', () => {
    const alerts = mcpAlerts(
      [server('datadog', 'needs_auth', 'Needs authentication'), server('claude.ai Datadog', 'failed', 'Failed to connect'), server('claude.ai GitHub', 'connected')],
      available,
      [datadogRead]
    )
    expect(alerts).toEqual([
      {
        server: 'datadog',
        profiles: ['datadog-read'],
        detail: 'datadog: Needs authentication; claude.ai Datadog: Failed to connect'
      }
    ])
  })

  it('alerts about an available server even when no profile uses it', () => {
    expect(mcpAlerts([server('claude.ai Datadog', 'connected'), server('claude.ai GitHub', 'failed', 'Failed to connect')], available, [])).toEqual([
      { server: 'github', profiles: [], detail: 'claude.ai GitHub: Failed to connect' }
    ])
  })

  it('stays quiet while one name of the server is connected, since the tools work through it', () => {
    expect(mcpAlerts([server('datadog', 'needs_auth'), server('claude.ai Datadog', 'connected'), server('claude.ai GitHub', 'connected')], available, [datadogRead])).toEqual([])
  })

  it('stays quiet about servers that are not available to Lite', () => {
    expect(mcpAlerts([server('idea', 'failed'), server('claude.ai Datadog', 'connected'), server('claude.ai GitHub', 'connected')], available, [])).toEqual([])
  })
})

describe('newAlerts', () => {
  it('returns only the servers that were not alerting before, so a lasting failure notifies once', () => {
    const datadog = { server: 'datadog', profiles: ['datadog-read'], detail: 'datadog: Failed to connect' }
    const jira = { server: 'sandbox-jira', profiles: ['tickets'], detail: 'sandbox-jira: Starts with Lite' }
    expect(newAlerts([datadog], [{ ...datadog, detail: 'datadog: Needs authentication' }, jira])).toEqual([jira])
  })
})
