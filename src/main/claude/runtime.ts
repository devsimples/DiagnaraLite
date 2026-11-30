import { spawn } from 'node:child_process'
import { buildClaudeArgs, type ClaudeSessionSpec } from './args'
import { JsonLineSplitter, encodeUserMessage } from './stream-json'

export interface ExitInfo {
  code: number | null
  signal: string | null
  /** Last part of stderr, for error messages. */
  stderr: string
}

/** A running `claude -p` session. Implemented by the CLI launcher and by test fakes. */
export interface ClaudeProcessHandle {
  send(text: string): void
  /** Closes stdin. The process exits once its current turn ends. */
  endInput(): void
  /** SIGINT: ends the current turn and keeps the session resumable. */
  interrupt(): void
  kill(): void
  onEvent(cb: (event: unknown) => void): void
  onExit(cb: (info: ExitInfo) => void): void
}

export interface ClaudeLauncher {
  launch(spec: ClaudeSessionSpec): ClaudeProcessHandle
}

const STDERR_TAIL = 4096

export class CliClaudeLauncher implements ClaudeLauncher {
  constructor(
    private readonly claudePath: string,
    private readonly env: NodeJS.ProcessEnv
  ) {}

  launch(spec: ClaudeSessionSpec): ClaudeProcessHandle {
    const child = spawn(this.claudePath, buildClaudeArgs(spec), { cwd: spec.cwd, env: this.env, stdio: ['pipe', 'pipe', 'pipe'] })
    const splitter = new JsonLineSplitter()
    let eventCb: (e: unknown) => void = () => {}
    let exitCb: (info: ExitInfo) => void = () => {}
    let stderr = ''
    let exited = false

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      for (const event of splitter.push(chunk)) eventCb(event)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL)
    })
    child.stdin.on('error', () => {
      // The process may close stdin first; the exit handler reports what happened.
    })
    const finish = (info: ExitInfo) => {
      if (exited) return
      exited = true
      for (const event of splitter.flush()) eventCb(event)
      exitCb(info)
    }
    child.on('error', (error) => finish({ code: null, signal: null, stderr: `${error.message}\n${stderr}` }))
    child.on('close', (code, signal) => finish({ code, signal, stderr }))

    return {
      send: (text) => {
        if (!child.stdin.destroyed) child.stdin.write(encodeUserMessage(text))
      },
      endInput: () => {
        if (!child.stdin.destroyed) child.stdin.end()
      },
      interrupt: () => {
        child.kill('SIGINT')
      },
      kill: () => {
        child.kill('SIGTERM')
      },
      onEvent: (cb) => {
        eventCb = cb
      },
      onExit: (cb) => {
        exitCb = cb
      }
    }
  }
}
