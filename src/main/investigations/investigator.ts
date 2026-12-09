import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Catalog } from '@shared/catalog'
import type { RunStatus, RunSummary } from '@shared/runs'
import type { SignatureStatus, SignatureSummary } from '@shared/signals'
import type { Verdict } from '@shared/verdict'
import type { ClaudeSessionSpec } from '../claude/args'
import type { DeleteSignaturesInput, DeleteSignaturesResult, LinkTicketInput, SetSignatureStatusInput, SetSignatureStatusResult } from '../mcp/server'
import { addAllowedTool } from '../pipelines/edit'
import type { PipelineRepository } from '../pipelines/repo'
import { formatStamp, type RateLimitMessage, type RunDeletedMessage, type RunEngine } from '../runs/engine'
import type { RunRepository } from '../runs/repo'
import type { SignatureQuery, SignatureStore } from '../signatures/store'
import { cardChatName, cardChatPrompt } from '../signatures/chat-prompt'
import { buildInvestigationLaunch } from './session'
import { parseVerdict, signatureStatusForVerdict } from './verdict'

export interface InvestigatorOptions {
  runs: RunRepository
  engine: RunEngine
  pipelines: PipelineRepository
  signatures: SignatureStore
  /** Current catalog. Throws when catalog.yaml is invalid. */
  catalog: () => Catalog
  appRoot: string
  maxConcurrent: number
  /** How long the queue waits after Claude reports the usage limit was reached. */
  rateLimitPauseMs: number
  now?: () => Date
}

export interface VerdictMessage {
  runId: string
  signatureId: string
  verdict: Verdict
}

/** Runs that still hold the signature: a new investigation for it would repeat work. */
const OPEN: RunStatus[] = ['queued', 'running', 'waiting_human']
/** Signature statuses a verdict may move forward. Anything else was set by the engineer and stays. */
const VERDICT_MAY_CHANGE: SignatureStatus[] = ['new', 'regression', 'investigating', 'triaged']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PRIORITY_MANUAL = -1
const PRIORITY_NORMAL = 0
const PRIORITY_OVERFLOW = 1

/**
 * Turns new signatures into investigation runs (slice 5). The queue lives in the runs table, so it survives restarts.
 * Emits `signatures-changed`, `pipelines-changed`, `verdict` (VerdictMessage) and `error-log`.
 */
export class Investigator extends EventEmitter {
  private chain: Promise<void> = Promise.resolve()
  private started = false
  private pausedUntil = 0
  private resumeTimer?: NodeJS.Timeout
  /** The engine reports a completed run again when its process exits. Each ending is applied once. */
  private readonly applied = new Set<string>()
  private readonly onRunUpdated = (run: RunSummary) => this.serial(() => this.runUpdated(run))
  private readonly onRateLimit = (m: RateLimitMessage) => this.rateLimited(m)
  private readonly onRunDeleted = (m: RunDeletedMessage) => {
    const signatureId = m.signatureId
    if (signatureId) this.serial(() => this.release(signatureId))
  }
  /** Runs queued while no provider was ready start once one is (story 003). */
  private readonly onProviderChanged = () => this.pump()

  constructor(private readonly o: InvestigatorOptions) {
    super()
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.o.engine.on('run-updated', this.onRunUpdated)
    this.o.engine.on('rate-limit', this.onRateLimit)
    this.o.engine.on('run-deleted', this.onRunDeleted)
    this.o.engine.on('provider-changed', this.onProviderChanged)
    this.serial(async () => {
      if (await this.o.signatures.releaseOrphanedInvestigations()) this.emit('signatures-changed')
    })
    this.pump()
  }

  stop(): void {
    this.started = false
    clearTimeout(this.resumeTimer)
    this.o.engine.off('run-updated', this.onRunUpdated)
    this.o.engine.off('rate-limit', this.onRateLimit)
    this.o.engine.off('run-deleted', this.onRunDeleted)
    this.o.engine.off('provider-changed', this.onProviderChanged)
  }

  /** Resolves once queued work has been handled. */
  async settle(): Promise<void> {
    let current: Promise<void>
    do {
      current = this.chain
      await current
    } while (current !== this.chain)
  }

  /**
   * New or regressed signatures from one tick. Only pipelines with `investigation.auto` start investigations
   * on their own; the others just show the errors on the board. Those beyond the per-tick limit wait behind the rest.
   */
  enqueue(pipelineId: string, sigs: SignatureSummary[]): Promise<string[]> {
    return this.exclusive(() => this.enqueueNow(pipelineId, sigs))
  }

  private async enqueueNow(pipelineId: string, sigs: SignatureSummary[]): Promise<string[]> {
    const pipeline = await this.o.pipelines.definition(pipelineId)
    if (!pipeline.investigation?.auto) return []
    const ids: string[] = []
    for (const sig of sigs) {
      if (await this.hasOpenRun(sig.id)) continue
      const priority = ids.length < pipeline.limits.maxNewSignaturesPerTick ? PRIORITY_NORMAL : PRIORITY_OVERFLOW
      ids.push(await this.createRun(pipelineId, pipeline.name, sig.id, priority))
    }
    if (ids.length) this.emit('signatures-changed')
    this.pump()
    return ids
  }

  /** Engineer asked for an investigation from the board. Returns the run that covers it. */
  investigate(signatureId: string): Promise<string> {
    return this.exclusive(() => this.investigateNow(signatureId))
  }

  private async investigateNow(signatureId: string): Promise<string> {
    const open = await this.o.runs.latestForSignature(signatureId)
    if (open && OPEN.includes(open.status)) return open.id
    const sig = await this.o.signatures.get(signatureId)
    if (!sig) throw new Error('signature not found')
    if (!sig.firstPipelineId) throw new Error('this signature has no pipeline to take the investigation prompt from')
    const pipeline = await this.o.pipelines.definition(sig.firstPipelineId)
    if (!pipeline.investigation) throw new Error(`pipeline ${pipeline.name} has no investigation block`)
    const id = await this.createRun(sig.firstPipelineId, pipeline.name, signatureId, PRIORITY_MANUAL)
    this.emit('signatures-changed')
    this.pump()
    return id
  }

  /**
   * Engineer asked to talk about a card from the board: a general chat seeded with what the card knows.
   * It is not tied to the card, so the card stays where it is and Investigate keeps working.
   */
  async chat(signatureId: string): Promise<RunSummary> {
    const signature = await this.o.signatures.get(signatureId)
    if (!signature) throw new Error('signature not found')
    const pipelineName = signature.firstPipelineId ? ((await this.o.pipelines.get(signature.firstPipelineId))?.name ?? null) : null
    const samples = await this.o.signatures.samples(signatureId)
    return this.o.engine.startChat({ prompt: cardChatPrompt({ signature, samples, pipelineName }), name: cardChatName(signature) })
  }

  /** The link_ticket tool: the ticket now exists, so the signature is ticketed (spec D4). */
  async linkTicket(runId: string | undefined, input: LinkTicketInput): Promise<string> {
    const run = runId ? await this.o.runs.get(runId) : undefined
    if (!run?.signatureId) throw new Error('link_ticket: this session is not investigating an error, so there is nothing to link')
    await this.o.runs.update(run.id, { linkedTicketKey: input.key })
    await this.o.signatures.linkTicket(run.signatureId, input.key, input.url ?? null)
    this.emit('signatures-changed')
    return `Ticket ${input.key} is linked to this error. Finish with the structured verdict, with ticket.action "${input.action}" and key "${input.key}".`
  }

  /** The signature_set_status tool: the engineer asked in the chat to move cards on the board. */
  async setSignatureStatus(runId: string | undefined, input: SetSignatureStatusInput): Promise<SetSignatureStatusResult> {
    const run = runId ? await this.o.runs.get(runId) : undefined
    if (run?.signatureId) {
      throw new Error('signature_set_status: only the engineer chat moves cards; an investigation reports its outcome in the verdict')
    }
    const result: SetSignatureStatusResult = { moved: [], skipped: [] }
    for (const id of input.ids) {
      const sig = UUID.test(id) ? await this.o.signatures.get(id) : undefined
      if (!sig) {
        result.skipped.push({ id, reason: 'not found' })
        continue
      }
      if (sig.status === input.status) {
        result.skipped.push({ id, reason: `already ${input.status}` })
        continue
      }
      if (await this.hasOpenRun(id)) {
        result.skipped.push({ id, reason: 'an investigation is open for it; wait for it to finish or cancel it on the Runs page' })
        continue
      }
      await this.o.signatures.setStatus(id, input.status)
      result.moved.push({ id, from: sig.status, to: input.status })
    }
    if (result.moved.length) this.emit('signatures-changed')
    return result
  }

  /**
   * The signature_delete tool: the engineer asked in the chat to delete cards from the board.
   * Serialized with enqueue and Investigate, so a card cannot be deleted while a run for it is being created.
   */
  deleteSignatures(runId: string | undefined, input: DeleteSignaturesInput): Promise<DeleteSignaturesResult> {
    return this.exclusive(() => this.deleteSignaturesNow(runId, input))
  }

  private async deleteSignaturesNow(runId: string | undefined, input: DeleteSignaturesInput): Promise<DeleteSignaturesResult> {
    const run = runId ? await this.o.runs.get(runId) : undefined
    if (run?.signatureId) throw new Error('signature_delete: only the engineer chat deletes cards; an investigation reports its outcome in the verdict')
    const result: DeleteSignaturesResult = { deleted: [], skipped: [] }
    for (const id of input.ids) {
      const sig = UUID.test(id) ? await this.o.signatures.get(id) : undefined
      if (!sig) {
        result.skipped.push({ id, reason: 'not found' })
        continue
      }
      if (await this.hasOpenRun(id)) {
        result.skipped.push({ id, reason: 'an investigation is open for it; wait for it to finish or cancel it on the Runs page' })
        continue
      }
      await this.o.signatures.delete(id)
      result.deleted.push({ id, service: sig.service, message: sig.normalizedMessage, status: sig.status })
    }
    if (result.deleted.length) this.emit('signatures-changed')
    return result
  }

  /** The signature_search tool. */
  async signatureSearch(runId: string | undefined, query: Omit<SignatureQuery, 'limit'>): Promise<object> {
    const current = runId ? (await this.o.runs.get(runId))?.signatureId : undefined
    const found = await this.o.signatures.search(query)
    return {
      signatures: found.map((s) => ({
        id: s.id,
        current: s.id === current,
        service: s.service,
        env: s.env,
        errorKind: s.errorKind,
        message: s.normalizedMessage,
        status: s.status,
        occurrences: s.occurrences,
        lastSeen: s.lastSeen,
        ticket: s.jiraKey,
        verdictTitle: s.verdict?.title ?? null
      }))
    }
  }

  /**
   * "Allow and resume" (spec D6, step 4): the tool goes into the pipeline's `access.tools`, so later
   * investigations get it too, and into this run's flags. Then the session resumes.
   */
  async allowAndResume(runId: string, tool: string): Promise<void> {
    const run = await this.o.runs.get(runId)
    if (!run) throw new Error(`run not found: ${runId}`)
    await this.o.engine.assertCanContinue(runId)
    if (run.pipelineId) {
      const pipeline = await this.o.pipelines.get(run.pipelineId)
      if (pipeline) {
        await this.o.pipelines.update(run.pipelineId, addAllowedTool(pipeline.yaml, tool))
        this.emit('pipelines-changed')
      }
    }
    const spec = ((await this.o.runs.launchSpec(runId)) ?? {}) as Partial<ClaudeSessionSpec>
    const allowedTools = [...new Set([...(spec.allowedTools ?? []), tool])]
    await this.o.runs.update(runId, { launchSpec: { ...spec, allowedTools } })
    await this.o.engine.resumeWithNewFlags(
      runId,
      `The engineer allowed \`${tool}\`. Retry what was denied and continue from where you stopped. Finish with the structured verdict.`
    )
  }

  private async hasOpenRun(signatureId: string): Promise<boolean> {
    const run = await this.o.runs.latestForSignature(signatureId)
    return run !== undefined && OPEN.includes(run.status)
  }

  private async createRun(pipelineId: string, pipelineName: string, signatureId: string, priority: number): Promise<string> {
    const id = randomUUID()
    const now = this.o.now?.() ?? new Date()
    await this.o.runs.create({
      id,
      name: `${pipelineName} · ${formatStamp(now)}`,
      kind: 'investigation',
      cwd: this.o.appRoot,
      status: 'queued',
      pipelineId,
      signatureId,
      priority
    })
    await this.o.signatures.markInvestigating(signatureId)
    return id
  }

  private pump(): void {
    this.serial(() => this.drain())
  }

  /**
   * Runs work in the same queue as the rest, so the check for an open run and the run it creates cannot interleave
   * with another call (two quick clicks on Investigate, or a click racing a tick). Errors go to the caller.
   */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work)
    this.chain = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private serial(work: () => Promise<void>): void {
    this.chain = this.chain.then(work).catch((error: unknown) => {
      this.emit('error-log', error)
    })
  }

  private async drain(): Promise<void> {
    while (this.started && Date.now() >= this.pausedUntil && this.o.engine.canStart()) {
      if ((await this.o.runs.countByStatus('investigation', 'running')) >= this.o.maxConcurrent) return
      const next = await this.o.runs.nextQueued('investigation')
      if (!next) return
      await this.launch(next)
    }
  }

  private async launch(run: RunSummary): Promise<void> {
    try {
      if (!run.pipelineId || !run.signatureId) throw new Error('the pipeline or signature of this run was deleted')
      const signature = await this.o.signatures.get(run.signatureId)
      if (!signature) throw new Error('signature not found')
      const built = buildInvestigationLaunch({
        pipeline: await this.o.pipelines.definition(run.pipelineId),
        catalog: this.o.catalog(),
        signature,
        regression: (await this.o.signatures.statusBeforeInvestigation(run.signatureId)) === 'regression',
        samples: await this.o.signatures.samples(run.signatureId),
        appRoot: this.o.appRoot
      })
      if (!built.ok) throw new Error(built.error)
      await this.o.engine.startQueued(run.id, { cwd: built.cwd, spec: built.spec, prompt: built.prompt })
    } catch (error) {
      await this.o.engine.failQueued(run.id, error instanceof Error ? error.message : String(error))
      if (run.signatureId) await this.release(run.signatureId)
    }
  }

  private async runUpdated(run: RunSummary): Promise<void> {
    if (run.kind !== 'investigation' || !run.signatureId) return
    const sig = await this.o.signatures.get(run.signatureId)
    if (!sig) return

    if (run.status === 'running' && (sig.status === 'new' || sig.status === 'regression')) {
      await this.o.signatures.markInvestigating(sig.id)
      this.emit('signatures-changed')
    } else if (run.status === 'completed') {
      const ending = `${run.id}@${run.endedAt}`
      if (this.applied.has(ending)) return
      this.applied.add(ending)
      await this.applyVerdict(run, sig)
    } else if (run.status !== 'running' && !OPEN.includes(run.status)) {
      await this.release(sig.id)
    }
    // A run waiting for the engineer holds no slot, so the queue moves on too.
    if (run.status !== 'running' && run.status !== 'queued') await this.drain()
  }

  private async applyVerdict(run: RunSummary, sig: SignatureSummary): Promise<void> {
    const result = (await this.o.runs.result(run.id)) as { structuredOutput?: unknown } | undefined
    const verdict = parseVerdict(result?.structuredOutput)
    if (!verdict) return this.release(sig.id)
    let status = VERDICT_MAY_CHANGE.includes(sig.status) ? signatureStatusForVerdict(verdict) : sig.status
    // A follow-up turn without a ticket does not undo a ticket created earlier.
    if (sig.status === 'ticketed' && status === 'triaged') status = 'ticketed'
    await this.o.signatures.setVerdict(sig.id, verdict, status)
    this.emit('signatures-changed')
    this.emit('verdict', { runId: run.id, signatureId: sig.id, verdict } satisfies VerdictMessage)

    // The verdict alone is not proof: a ticket counts only when link_ticket recorded it (spec section 7).
    if (verdict.ticket.action !== 'none' && !(await this.o.runs.get(run.id))?.linkedTicketKey) {
      const ticket = verdict.ticket.key ? `ticket ${verdict.ticket.key}` : 'a ticket'
      await this.o.engine.flagNeedsAttention(run.id, `The verdict says ${ticket} was ${verdict.ticket.action}, but link_ticket was not called. Check the ticket and link it.`)
    }
  }

  /** The investigation ended without a verdict: the signature gets its earlier status back and can be investigated again. */
  private async release(signatureId: string): Promise<void> {
    if (await this.o.signatures.releaseInvestigation(signatureId)) this.emit('signatures-changed')
  }

  private rateLimited(m: RateLimitMessage): void {
    if (m.status !== 'rejected') return
    this.pausedUntil = Date.now() + this.o.rateLimitPauseMs
    clearTimeout(this.resumeTimer)
    this.resumeTimer = setTimeout(() => this.pump(), this.o.rateLimitPauseMs)
    this.resumeTimer.unref()
  }
}
