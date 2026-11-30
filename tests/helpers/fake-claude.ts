import type { ClaudeSessionSpec } from '../../src/main/claude/args'
import type { ClaudeLauncher, ClaudeProcessHandle } from '../../src/main/claude/runtime'

/** In-memory stand-in for a `claude -p` process. Tests drive it by emitting events and exits. */
export class FakeProcess implements ClaudeProcessHandle {
  sent: string[] = []
  inputEnded = false
  interrupted = false
  private eventCb: (e: unknown) => void = () => {}
  private exitCb: (info: { code: number | null; signal: string | null; stderr: string }) => void = () => {}
  constructor(readonly spec: ClaudeSessionSpec) {}
  send(text: string): void { this.sent.push(text) }
  endInput(): void { this.inputEnded = true }
  interrupt(): void { this.interrupted = true }
  kill(): void { this.exit(null, 'SIGTERM') }
  onEvent(cb: (e: unknown) => void): void { this.eventCb = cb }
  onExit(cb: (info: { code: number | null; signal: string | null; stderr: string }) => void): void { this.exitCb = cb }
  emit(e: unknown): void { this.eventCb(e) }
  exit(code: number | null, signal: string | null = null, stderr = ''): void { this.exitCb({ code, signal, stderr }) }
}

export class FakeLauncher implements ClaudeLauncher {
  launched: FakeProcess[] = []
  launch(spec: ClaudeSessionSpec): ClaudeProcessHandle {
    const p = new FakeProcess(spec)
    this.launched.push(p)
    return p
  }
  get last(): FakeProcess {
    const p = this.launched.at(-1)
    if (!p) throw new Error('nothing launched')
    return p
  }
}

export const flush = () => new Promise((r) => setTimeout(r, 30))
