import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { AI_PROVIDER_LABELS, readOnlyReason, type AiProviderId } from '@shared/ai-provider'
import type { RunEventRecord, RunStatus, RunSummary, StartRunInput } from '@shared/runs'
import { mergeSessionSpecs, type ClaudeSessionSpec } from '../claude/args'
import type { ClaudeLauncher, ClaudeProcessHandle, ExitInfo } from '../claude/runtime'
import { classifyEvent } from '../claude/stream-json'
import type { RunRepository } from './repo'
import { statusAfterResult, transition, type RunTransition } from './state'

export interface RunEngineOptions {
  defaultCwd: string
  /** How long an idle session keeps stdin open for follow-up messages. */
  idleCloseMs: number
  /** Extra flags applied to every session. */
  baseSpec?: Partial<ClaudeSessionSpec>
  /** Per-run flags, such as the Lite MCP config that carries the run id. */
  sessionExtras?: (runId: string, cwd: string) => Partial<ClaudeSessionSpec>
  /** The AI provider the launcher runs. Defaults to Claude Code. */
  provider?: AiProviderId
}

/** The one provider new sessions run with (story 003). Without a launcher, `notReady` says why nothing can start. */
export interface ActiveProvider {
  id: AiProviderId
  launcher?: ClaudeLauncher
  notReady?: string
}

export const HUMAN_REQUEST_REPLY =
  'Question recorded and the engineer was notified. End your turn now with a short summary of what you know so far. ' +
  'The answer will arrive as a new message in this same session.'

export interface HumanRequestedMessage {
  runId: string
  question: string
  context?: string
  provider: AiProviderId
}

interface LiveRun {
  process: ClaudeProcessHandle
  status: RunStatus
  seq: number
  chain: Promise<void>
  idleTimer?: NodeJS.Timeout
  /** Stdin was closed after the idle time. The process is on its way out and takes no more messages. */
  closing: boolean
  interruptedByUser: boolean
  requiresStructuredOutput: boolean
  waitingHuman: boolean
  /** Resolves once the process exited and the run left the live map. */
  exited: Promise<void>
  markExited: () => void
  /** Provider whose process this is, for messages that name it. */
  provider: AiProviderId
}

/** Flags and first message for a run created in the queue, such as an investigation. */
export interface QueuedLaunch {
  /** Replaces the cwd recorded when the run was queued. */
  cwd?: string
  spec: Partial<ClaudeSessionSpec>
  prompt: string
}

/** The MCP servers a session reported when it started, with their status (`connected`, `needs-auth`, `failed`, `pending`). */
export interface SessionMcpMessage {
  runId: string
  servers: { name: string; status: string }[]
}

export interface RateLimitMessage {
  runId: string
  status: string
  window?: string
}

export interface RunDeletedMessage {
  runId: string
  signatureId: string | null
}

export interface RunEventMessage {
  runId: string
  seq: number
  payload: unknown
}

/**
 * Owns the claude processes: starts and resumes sessions, stores their events and keeps run status.
 * Emits `run-updated` with a RunSummary, `run-event` with a RunEventMessage, `rate-limit` with a RateLimitMessage
 * and `run-deleted` with a RunDeletedMessage.
 */
export class RunEngine extends EventEmitter {
  private readonly live = new Map<string, LiveRun>()
  private readonly pending = new Set<Promise<void>>()
  /** Set on app quit: the processes exit because Lite closes, so their runs are not failures. */
  private shuttingDown = false
  private active: ActiveProvider

  constructor(
    private readonly repo: RunRepository,
    launcher: ClaudeLauncher | undefined,
    private readonly options: RunEngineOptions
  ) {
    super()
    this.active = { id: options.provider ?? 'claude-code', ...(launcher ? { launcher } : {}) }
  }

  /**
   * Makes `provider` the one new sessions run with. Switching to another provider is refused while a turn is running,
   * because that run could not be continued afterwards.
   */
  async setProvider(provider: ActiveProvider): Promise<void> {
    if (provider.id !== this.active.id) {
      const running = await this.runningNames()
      if (running.length) throw new Error(`Stop the runs in progress before switching: ${running.join(', ')}`)
      // Idle sessions stay resumable by their own provider; their processes must not outlive the switch.
      for (const live of this.live.values()) {
        clearTimeout(live.idleTimer)
        live.process.kill()
      }
      await Promise.all([...this.live.values()].map((l) => l.exited))
    }
    this.active = provider
    this.emit('provider-changed', provider.id)
  }

  /** Names of the runs in the middle of a turn. */
  async runningNames(): Promise<string[]> {
    const ids = [...this.live.entries()].filter(([, l]) => l.status === 'running').map(([id]) => id)
    return Promise.all(ids.map(async (id) => (await this.repo.get(id))?.name ?? id))
  }

  /** False while the active provider is not ready. The investigation queue waits instead of failing its runs. */
  canStart(): boolean {
    return this.active.launcher !== undefined
  }

  async startChat(input: StartRunInput): Promise<RunSummary> {
    this.mustLauncher()
    const id = randomUUID()
    const cwd = input.cwd ?? this.options.defaultCwd
    const name = input.name ?? `chat · ${formatStamp(new Date())}`
    await this.repo.create({ id, name, kind: 'general_chat', cwd, status: 'queued', provider: this.active.id })
    const status = transition('queued', 'start')
    const flags: Partial<ClaudeSessionSpec> = { ...(input.model ? { model: input.model } : {}), ...(input.effort ? { effort: input.effort } : {}) }
    await this.repo.update(id, { status, startedAt: new Date(), launchSpec: flags })
    this.launch(id, { ...flags, sessionId: id, mode: 'start', cwd, name }, status, 1, input.prompt)
    return this.mustGet(id)
  }

  /** Starts a run that was created with status `queued`. The flags are stored so every resume reuses them. */
  async startQueued(runId: string, launch: QueuedLaunch): Promise<void> {
    this.mustLauncher()
    const run = await this.repo.get(runId)
    if (!run) throw new Error(`run not found: ${runId}`)
    const status = transition(run.status, 'start')
    const cwd = launch.cwd ?? run.cwd
    await this.repo.update(runId, { status, cwd, startedAt: new Date(), launchSpec: launch.spec, provider: this.active.id })
    this.launch(runId, { ...launch.spec, sessionId: runId, mode: 'start', cwd, name: run.name }, status, 1, launch.prompt)
  }

  /** A queued run whose flags could not be built, for example a repo missing from the catalog. */
  async failQueued(runId: string, error: string): Promise<void> {
    const run = await this.repo.get(runId)
    if (!run) throw new Error(`run not found: ${runId}`)
    await this.repo.update(runId, { status: transition(run.status, 'launch_failed'), endedAt: new Date(), error })
    await this.emitUpdate(runId)
  }

  async send(runId: string, text: string): Promise<void> {
    let live = this.live.get(runId)
    if (live?.closing) {
      // Its stdin is closed, so the message would be lost. Wait for the exit and resume in a new process.
      await live.exited
      live = undefined
    }
    const run = await this.repo.get(runId)
    if (!run) throw new Error(`run not found: ${runId}`)
    this.assertWritable(run)
    if (!live) this.mustLauncher()
    if (run.status === 'waiting_human') await this.repo.answerHumanRequests(runId, text)

    if (live) {
      clearTimeout(live.idleTimer)
      if (live.status !== 'running') await this.setStatus(runId, live, transition(live.status, 'resume'), { endedAt: null })
      live.process.send(text)
      return
    }

    const created = await this.repo.isSessionCreated(runId)
    const stored = ((await this.repo.launchSpec(runId)) ?? {}) as Partial<ClaudeSessionSpec>
    const status = transition(run.status, 'resume')
    await this.repo.update(runId, { status, endedAt: null, error: null })
    const seq = await this.repo.nextSeq(runId)
    const spec: ClaudeSessionSpec = created
      ? { ...stored, sessionId: runId, mode: 'resume', cwd: run.cwd }
      : { ...stored, sessionId: runId, mode: 'start', cwd: run.cwd, name: run.name }
    this.launch(runId, spec, status, seq, text)
  }

  /**
   * Resumes with the flags stored for the run, after they changed (for example "Allow and resume").
   * An idle process keeps the old flags, so it is stopped first.
   */
  async resumeWithNewFlags(runId: string, text: string): Promise<void> {
    const live = this.live.get(runId)
    if (live) {
      if (live.status === 'running') throw new Error('wait for the current turn to end before changing permissions')
      clearTimeout(live.idleTimer)
      live.process.kill()
      await live.exited
    }
    await this.send(runId, text)
  }

  /** A run that ended well but failed a Lite check, such as a ticket reported without link_ticket. */
  async flagNeedsAttention(runId: string, reason: string): Promise<void> {
    const run = await this.repo.get(runId)
    if (!run) throw new Error(`run not found: ${runId}`)
    const status = transition(run.status, 'verification_failed')
    const live = this.live.get(runId)
    if (live) live.status = status
    await this.repo.update(runId, { status, error: reason })
    await this.emitUpdate(runId)
  }

  /** Called by the Lite MCP tool. The run goes to `waiting_human` when the current turn ends (ADR 0005). */
  async requestHuman(runId: string | undefined, question: string, context?: string): Promise<string> {
    const live = runId ? this.live.get(runId) : undefined
    if (!runId || !live) throw new Error('request_human: this session is not running')
    await this.repo.createHumanRequest(runId, context ? `${question}\n\nContext: ${context}` : question)
    live.waitingHuman = true
    this.emit('human-requested', { runId, question, ...(context ? { context } : {}), provider: live.provider } satisfies HumanRequestedMessage)
    return HUMAN_REQUEST_REPLY
  }

  /** Deletes the run from Lite. An idle process is stopped first; a turn in progress must be stopped by the engineer. Returns false when the run was already gone. */
  async remove(runId: string): Promise<boolean> {
    const live = this.live.get(runId)
    if (live) {
      if (live.status === 'running') throw new Error('stop the run before deleting it')
      clearTimeout(live.idleTimer)
      live.process.kill()
      await live.exited
    }
    const run = await this.repo.get(runId)
    if (!run) return false
    await this.repo.delete(runId)
    this.emit('run-deleted', { runId, signatureId: run.signatureId } satisfies RunDeletedMessage)
    return true
  }

  /** Deletes runs that finished before the date. Open runs stay. Returns how many were deleted. */
  async removeFinishedBefore(date: Date): Promise<number> {
    return (await this.removeMany(await this.repo.finishedBefore(date))).removed
  }

  /** Deletes the given runs. Runs in the middle of a turn are skipped, not stopped. */
  async removeMany(runIds: string[]): Promise<{ removed: number; skipped: number }> {
    let removed = 0
    let skipped = 0
    for (const id of runIds) {
      if (this.live.get(id)?.status === 'running') {
        skipped++
        continue
      }
      if (await this.remove(id)) removed++
    }
    return { removed, skipped }
  }

  /** Changes the name shown in Lite. The Claude Code session keeps its own title. */
  async rename(runId: string, name: string): Promise<void> {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('the name cannot be empty')
    await this.repo.update(runId, { name: trimmed })
    await this.emitUpdate(runId)
  }

  async interrupt(runId: string): Promise<void> {
    const live = this.live.get(runId)
    if (!live) {
      const run = await this.repo.get(runId)
      if (run?.status === 'queued') {
        await this.repo.update(runId, { status: transition('queued', 'cancelled'), endedAt: new Date() })
        await this.emitUpdate(runId)
      }
      return
    }
    live.interruptedByUser = true
    live.process.interrupt()
  }

  async get(id: string): Promise<RunSummary | undefined> {
    const run = await this.repo.get(id)
    return run ? { ...run, live: this.live.has(id) } : undefined
  }

  events(id: string, afterSeq?: number): Promise<RunEventRecord[]> {
    return this.repo.events(id, afterSeq)
  }

  async list(limit = 100): Promise<RunSummary[]> {
    const runs = await this.repo.list(limit)
    return runs.map((r) => ({ ...r, live: this.live.has(r.id) }))
  }

  /** Stops every process on app quit. Their runs become `interrupted` on the next start. */
  shutdown(): void {
    this.shuttingDown = true
    for (const live of this.live.values()) {
      clearTimeout(live.idleTimer)
      live.process.kill()
    }
  }

  private launch(runId: string, spec: ClaudeSessionSpec, status: RunStatus, firstSeq: number, firstMessage: string): void {
    const process = this.mustLauncher().launch(mergeSessionSpecs(this.options.baseSpec ?? {}, this.options.sessionExtras?.(runId, spec.cwd) ?? {}, spec))
    let markExited = () => {}
    const exited = new Promise<void>((resolve) => {
      markExited = resolve
    })
    const live: LiveRun = {
      process,
      status,
      seq: firstSeq - 1,
      chain: Promise.resolve(),
      closing: false,
      interruptedByUser: false,
      requiresStructuredOutput: spec.jsonSchema !== undefined,
      waitingHuman: false,
      provider: this.active.id,
      exited,
      markExited
    }
    this.live.set(runId, live)
    process.onEvent((event) => this.onEvent(runId, live, event))
    process.onExit((info) => this.onExit(runId, live, info))
    process.send(firstMessage)
    void this.emitUpdate(runId)
  }

  private onEvent(runId: string, live: LiveRun, event: unknown): void {
    const seq = ++live.seq
    this.enqueue(live, async () => {
      await this.repo.appendEvent(runId, seq, event)
      this.emit('run-event', { runId, seq, payload: event } satisfies RunEventMessage)
    })

    const signal = classifyEvent(event)
    switch (signal.kind) {
      case 'init':
        this.enqueue(live, () => this.repo.update(runId, { sessionCreated: true, ...(signal.model ? { model: signal.model } : {}) }))
        this.emit('session-mcp', { runId, servers: signal.mcpServers } satisfies SessionMcpMessage)
        break
      case 'session_state':
        clearTimeout(live.idleTimer)
        if (signal.state === 'idle') {
          live.idleTimer = setTimeout(() => {
            live.closing = true
            live.process.endInput()
          }, this.options.idleCloseMs)
        }
        break
      case 'rate_limit':
        this.emit('rate-limit', { runId, status: signal.status, ...(signal.window ? { window: signal.window } : {}) } satisfies RateLimitMessage)
        break
      case 'title':
        if (signal.title) this.enqueue(live, () => this.repo.update(runId, { name: signal.title }))
        break
      case 'result': {
        if (live.status !== 'running') break
        const next = statusAfterResult(signal, { requiresStructuredOutput: live.requiresStructuredOutput, waitingHuman: live.waitingHuman })
        live.waitingHuman = false
        this.enqueue(live, () =>
          this.setStatus(runId, live, next, {
            endedAt: new Date(),
            ...(signal.costUsd !== undefined ? { costUsd: signal.costUsd } : {}),
            ...(signal.numTurns !== undefined ? { turns: signal.numTurns } : {}),
            result: { text: signal.text ?? null, structuredOutput: signal.structuredOutput ?? null, permissionDenials: signal.permissionDenials, subtype: signal.subtype }
          })
        )
        break
      }
      default:
        break
    }
  }

  private onExit(runId: string, live: LiveRun, info: ExitInfo): void {
    clearTimeout(live.idleTimer)
    this.enqueue(live, async () => {
      if (this.live.get(runId) === live) this.live.delete(runId)
      live.markExited()
      // On quit the status stays as it is: interruptOrphans marks runs left in `running` as interrupted on the next start.
      if (this.shuttingDown) return
      if (live.status === 'running') {
        const event: RunTransition = live.interruptedByUser ? 'cancelled' : 'process_failed'
        const error = live.interruptedByUser ? null : describeExit(info, live.provider)
        await this.setStatus(runId, live, transition('running', event), { endedAt: new Date(), error })
      } else {
        await this.emitUpdate(runId)
      }
    })
  }

  private async setStatus(runId: string, live: LiveRun, status: RunStatus, patch: Parameters<RunRepository['update']>[1] = {}): Promise<void> {
    live.status = status
    await this.repo.update(runId, { ...patch, status })
    await this.emitUpdate(runId)
  }

  private enqueue(live: LiveRun, work: () => Promise<unknown>): void {
    const next = live.chain.then(work).then(
      () => undefined,
      (error: unknown) => {
        this.emit('error-log', error)
      }
    )
    live.chain = next
    this.pending.add(next)
    void next.finally(() => this.pending.delete(next))
  }

  /** Resolves once every queued write and status change has finished. */
  async settle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending])
  }

  private async emitUpdate(runId: string): Promise<void> {
    const run = await this.get(runId)
    if (run) this.emit('run-updated', run)
  }

  /** Throws when the run cannot be continued now, before a caller changes anything for it (for example "Allow and resume"). */
  async assertCanContinue(runId: string): Promise<void> {
    const run = await this.repo.get(runId)
    if (!run) throw new Error(`run not found: ${runId}`)
    this.assertWritable(run)
  }

  /** A run of another provider than the active one can be read, not continued (story 003). */
  private assertWritable(run: Pick<RunSummary, 'provider'>): void {
    const reason = readOnlyReason(run, this.active.id)
    if (reason) throw new Error(reason)
  }

  private mustLauncher(): ClaudeLauncher {
    if (!this.active.launcher) throw new Error(this.active.notReady ?? 'No AI provider is ready. See Settings, AI provider.')
    return this.active.launcher
  }

  private async mustGet(id: string): Promise<RunSummary> {
    const run = await this.get(id)
    if (!run) throw new Error(`run not found after create: ${id}`)
    return run
  }
}

function describeExit(info: ExitInfo, provider: AiProviderId): string {
  const how = info.signal ? `signal ${info.signal}` : `code ${String(info.code)}`
  const tail = info.stderr.trim().split('\n').slice(-5).join('\n')
  const who = AI_PROVIDER_LABELS[provider]
  return tail ? `${who} exited with ${how}: ${tail}` : `${who} exited with ${how} and no result`
}

export function formatStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
