import { spawn } from 'node:child_process'
import { toolPrefixOf } from '@shared/catalog'
import type { McpServerTools, McpToolInfo } from '@shared/system'
import { JsonLineSplitter } from '../claude/stream-json'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** False for tools the server shows only to its own UI (`_meta.ui.visibility` without `model`). */
function modelCanCall(tool: Obj): boolean {
  const ui = isObj(tool._meta) && isObj(tool._meta.ui) ? tool._meta.ui : undefined
  return !Array.isArray(ui?.visibility) || ui.visibility.includes('model')
}

function toolOf(tool: Obj): McpToolInfo {
  const hints = isObj(tool.annotations) ? tool.annotations : {}
  return { name: str(tool.name) ?? '', readOnly: hints.readOnly === true, destructive: hints.destructive === true }
}

/** Reads the response of Claude Code's `mcp_status` control request. */
export function parseMcpStatus(response: unknown): McpServerTools[] {
  const servers = isObj(response) && Array.isArray(response.mcpServers) ? response.mcpServers.filter(isObj) : []
  return servers.map((s) => {
    const name = str(s.name) ?? ''
    const error = str(s.error)
    const tools = Array.isArray(s.tools) ? s.tools.filter(isObj).filter(modelCanCall).map(toolOf) : []
    return { name, toolPrefix: toolPrefixOf(name), status: str(s.status) ?? 'unknown', ...(error ? { error } : {}), tools }
  })
}

/** A `claude -p` process in stream-json mode, seen as lines in and events out. Implemented by the CLI and by test fakes. */
export interface ProbeChannel {
  write(line: string): void
  onEvent(cb: (event: unknown) => void): void
  onExit(cb: (info: { code: number | null; stderr: string }) => void): void
  kill(): void
}

/**
 * Asks a Claude session which tools its MCP servers offer, with control requests only. No prompt is sent,
 * so no model call is made and nothing counts against the plan.
 */
export function probeMcpTools(channel: ProbeChannel, opts: { pollMs: number; settleMs?: number; timeoutMs: number }): Promise<McpServerTools[]> {
  return new Promise((resolve, reject) => {
    const settleAt = Date.now() + (opts.settleMs ?? 0)
    let seq = 0
    let latest: McpServerTools[] | undefined
    let poll: NodeJS.Timeout | undefined
    let done = false
    const finish = (outcome: () => void) => {
      if (done) return
      done = true
      clearTimeout(deadline)
      clearTimeout(poll)
      channel.kill()
      outcome()
    }
    const deadline = setTimeout(
      () => finish(() => (latest ? resolve(latest) : reject(new Error(`Claude Code did not answer within ${opts.timeoutMs / 1000}s`)))),
      opts.timeoutMs
    )
    const request = (subtype: string) => {
      seq += 1
      channel.write(JSON.stringify({ type: 'control_request', request_id: `lite-${seq}`, request: { subtype } }) + '\n')
    }
    channel.onEvent((event) => {
      if (!isObj(event) || event.type !== 'control_response' || !isObj(event.response)) return
      const r = event.response
      if (r.subtype === 'error') return finish(() => reject(new Error(`Claude Code: ${str(r.error) ?? 'control request failed'}`)))
      if (r.request_id === 'lite-1') return request('mcp_status')
      latest = parseMcpStatus(r.response)
      // Servers connect in the background after the session starts. claude.ai connectors join the list a moment later.
      if (latest.some((s) => s.status === 'pending') || Date.now() < settleAt) {
        poll = setTimeout(() => request('mcp_status'), opts.pollMs)
        return
      }
      const servers = latest
      finish(() => resolve(servers))
    })
    channel.onExit(({ code, stderr }) =>
      finish(() => reject(new Error(`Claude Code exited with code ${code}: ${stderr.trim().split('\n').pop() || 'no output'}`)))
    )
    request('initialize')
  })
}

const STDERR_TAIL = 4096

/**
 * Starts `claude -p` in `cwd` the way Lite sessions start, with the same MCP servers, but without hooks
 * and without saving a session. It waits on stdin, so it does nothing until `probeMcpTools` writes to it.
 */
export function spawnProbeChannel(claudePath: string, env: NodeJS.ProcessEnv, cwd: string, mcpConfigPaths: string[] = []): ProbeChannel {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence']
  args.push('--settings', JSON.stringify({ disableAllHooks: true }))
  for (const path of mcpConfigPaths) args.push('--mcp-config', path)
  const child = spawn(claudePath, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const splitter = new JsonLineSplitter()
  let eventCb: (e: unknown) => void = () => {}
  let exitCb: (info: { code: number | null; stderr: string }) => void = () => {}
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    for (const event of splitter.push(chunk)) eventCb(event)
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_TAIL)
  })
  child.stdin.on('error', () => {
    // Closed by an exiting process; the exit handler reports it.
  })
  child.on('error', (error) => exitCb({ code: null, stderr: `${error.message}\n${stderr}` }))
  child.on('close', (code) => exitCb({ code, stderr }))
  return {
    write: (line) => {
      if (!child.stdin.destroyed) child.stdin.write(line)
    },
    onEvent: (cb) => {
      eventCb = cb
    },
    onExit: (cb) => {
      exitCb = cb
    },
    kill: () => {
      child.kill('SIGTERM')
    }
  }
}
