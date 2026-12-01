import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMcpStatus, probeMcpTools, type ProbeChannel } from '../src/main/system/mcp-tools'

/** Shape of the `mcp_status` control response, trimmed from a real Claude Code run. */
const STATUS = {
  mcpServers: [
    { name: 'datadog', status: 'needs-auth', scope: 'user', source: 'user' },
    { name: 'idea', status: 'failed', error: 'ECONNREFUSED: Unable to connect.', scope: 'user' },
    {
      name: 'claude.ai Atlassian MCP',
      status: 'connected',
      scope: 'claudeai',
      tools: [
        { name: 'getJiraIssue', annotations: { readOnly: true } },
        { name: 'getAtlassianHomeData', annotations: { readOnly: true }, _meta: { ui: { visibility: ['app'] } } },
        { name: 'createJiraIssue', annotations: { readOnly: false, openWorld: true } },
        { name: 'executeDestructive', annotations: { destructive: true } }
      ]
    }
  ]
}

describe('parseMcpStatus', () => {
  it('reads each server with its tool prefix, status and the tools the model can call', () => {
    expect(parseMcpStatus(STATUS)).toEqual([
      { name: 'datadog', toolPrefix: 'mcp__datadog__', status: 'needs-auth', tools: [] },
      { name: 'idea', toolPrefix: 'mcp__idea__', status: 'failed', error: 'ECONNREFUSED: Unable to connect.', tools: [] },
      {
        name: 'claude.ai Atlassian MCP',
        toolPrefix: 'mcp__claude_ai_Atlassian_MCP__',
        status: 'connected',
        tools: [
          { name: 'getJiraIssue', readOnly: true, destructive: false },
          { name: 'createJiraIssue', readOnly: false, destructive: false },
          { name: 'executeDestructive', readOnly: false, destructive: true }
        ]
      }
    ])
  })
})

/** A fake `claude -p` that answers control requests with whatever the test queues. */
function fakeChannel() {
  const written: Record<string, unknown>[] = []
  let eventCb: (e: unknown) => void = () => {}
  let exitCb: (info: { code: number | null; stderr: string }) => void = () => {}
  const channel: ProbeChannel & { killed: boolean } = {
    killed: false,
    write: (line) => written.push(JSON.parse(line) as Record<string, unknown>),
    onEvent: (cb) => {
      eventCb = cb
    },
    onExit: (cb) => {
      exitCb = cb
    },
    kill: () => {
      channel.killed = true
    }
  }
  const last = () => written[written.length - 1] as { request_id: string; request: { subtype: string } }
  const reply = (response: unknown) => eventCb({ type: 'control_response', response: { subtype: 'success', request_id: last().request_id, response } })
  const fail = (error: string) => eventCb({ type: 'control_response', response: { subtype: 'error', request_id: last().request_id, error } })
  return { channel, written, last, reply, fail, exit: (code: number, stderr = '') => exitCb({ code, stderr }) }
}

const pending = { mcpServers: [{ name: 'claude.ai Datadog', status: 'pending' }] }
const connected = { mcpServers: [{ name: 'claude.ai Datadog', status: 'connected', tools: [{ name: 'search_datadog_logs', annotations: { readOnly: true } }] }] }

describe('probeMcpTools', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('initializes, asks for the MCP status, and stops the process without sending a prompt', async () => {
    const f = fakeChannel()
    const result = probeMcpTools(f.channel, { pollMs: 1000, timeoutMs: 30_000 })
    expect(f.last().request.subtype).toBe('initialize')
    f.reply({})
    expect(f.last().request.subtype).toBe('mcp_status')
    f.reply(connected)
    await expect(result).resolves.toEqual([
      { name: 'claude.ai Datadog', toolPrefix: 'mcp__claude_ai_Datadog__', status: 'connected', tools: [{ name: 'search_datadog_logs', readOnly: true, destructive: false }] }
    ])
    expect(f.channel.killed).toBe(true)
    expect(f.written.every((m) => m.type === 'control_request')).toBe(true)
  })

  it('asks again while a server is still connecting', async () => {
    const f = fakeChannel()
    const result = probeMcpTools(f.channel, { pollMs: 1000, timeoutMs: 30_000 })
    f.reply({})
    f.reply(pending)
    expect(f.written).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.written).toHaveLength(3)
    expect(f.last().request.subtype).toBe('mcp_status')
    f.reply(connected)
    await expect(result).resolves.toMatchObject([{ status: 'connected' }])
  })

  it('returns what it has when servers are still connecting at the deadline', async () => {
    const f = fakeChannel()
    const result = probeMcpTools(f.channel, { pollMs: 1000, timeoutMs: 2500 })
    f.reply({})
    f.reply(pending)
    await vi.advanceTimersByTimeAsync(1000)
    f.reply(pending)
    await vi.advanceTimersByTimeAsync(1000)
    f.reply(pending)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(result).resolves.toEqual([{ name: 'claude.ai Datadog', toolPrefix: 'mcp__claude_ai_Datadog__', status: 'pending', tools: [] }])
    expect(f.channel.killed).toBe(true)
  })

  it('fails when Claude Code never answers', async () => {
    const f = fakeChannel()
    const result = probeMcpTools(f.channel, { pollMs: 1000, timeoutMs: 2000 })
    const assertion = expect(result).rejects.toThrow(/did not answer/)
    await vi.advanceTimersByTimeAsync(2000)
    await assertion
    expect(f.channel.killed).toBe(true)
  })

  it('fails with the error of a control request', async () => {
    const f = fakeChannel()
    const result = probeMcpTools(f.channel, { pollMs: 1000, timeoutMs: 30_000 })
    f.fail('unknown subtype')
    await expect(result).rejects.toThrow('unknown subtype')
    expect(f.channel.killed).toBe(true)
  })

  it('fails with stderr when the process exits first', async () => {
    const f = fakeChannel()
    const result = probeMcpTools(f.channel, { pollMs: 1000, timeoutMs: 30_000 })
    f.exit(1, 'Error: not logged in\n')
    await expect(result).rejects.toThrow('not logged in')
  })

  it('keeps asking for a moment even when nothing is pending, because claude.ai connectors join the list late', async () => {
    const f = fakeChannel()
    const result = probeMcpTools(f.channel, { pollMs: 1000, settleMs: 1500, timeoutMs: 30_000 })
    f.reply({})
    f.reply({ mcpServers: [{ name: 'datadog', status: 'needs-auth' }] })
    await vi.advanceTimersByTimeAsync(1000)
    f.reply({ mcpServers: [{ name: 'datadog', status: 'needs-auth' }, ...connected.mcpServers] })
    await vi.advanceTimersByTimeAsync(1000)
    f.reply({ mcpServers: [{ name: 'datadog', status: 'needs-auth' }, ...connected.mcpServers] })
    await expect(result).resolves.toMatchObject([{ name: 'datadog' }, { name: 'claude.ai Datadog', status: 'connected' }])
  })
})
