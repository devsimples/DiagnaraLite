import { and, asc, count, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm'
import { CLAUDE_EFFORTS, type ClaudeEffort, FINAL_STATUSES, type PermissionDenial, type RunEventRecord, type RunKind, type RunStatus, type RunSummary } from '@shared/runs'
import type { AiProviderId } from '@shared/ai-provider'
import type { Orm } from '../db/client'
import { humanRequests, runEvents, runs } from '../db/schema'
import { parseVerdict } from '../investigations/verdict'

export interface NewRun {
  id: string
  name: string
  kind: RunKind
  cwd: string
  status: RunStatus
  pipelineId?: string | null
  signatureId?: string | null
  priority?: number
  /** Set when the run starts. Queued runs get it from `update` when they leave the queue. */
  provider?: AiProviderId
}

export interface RunPatch {
  status?: RunStatus
  cwd?: string
  name?: string
  startedAt?: Date
  endedAt?: Date | null
  costUsd?: number
  turns?: number
  result?: unknown
  error?: string | null
  sessionCreated?: boolean
  launchSpec?: unknown
  model?: string
  linkedTicketKey?: string | null
  provider?: AiProviderId
}

type RunRow = typeof runs.$inferSelect

function toSummary(row: RunRow): RunSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    status: row.status as RunStatus,
    cwd: row.cwd,
    pipelineId: row.pipelineId,
    signatureId: row.signatureId,
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    costUsd: row.costUsd,
    turns: row.turns,
    error: row.error,
    live: false,
    verdict: row.kind === 'investigation' ? (parseVerdict((row.result as { structuredOutput?: unknown } | null)?.structuredOutput) ?? null) : null,
    permissionDenials: denials((row.result as { permissionDenials?: unknown } | null)?.permissionDenials),
    linkedTicketKey: row.linkedTicketKey,
    model: row.model,
    effort: effortOf(row.launchSpec),
    provider: row.provider ?? null
  }
}

/** Claude Code does not report the effort, so it comes from the flags the run was started with. */
function effortOf(spec: unknown): ClaudeEffort | null {
  const effort = (spec as { effort?: unknown } | null)?.effort
  return CLAUDE_EFFORTS.find((e) => e === effort) ?? null
}

/** The CLI reports `{ tool_name, tool_use_id, tool_input }` per denied call. Repeated calls of a tool show once. */
function denials(raw: unknown): PermissionDenial[] {
  if (!Array.isArray(raw)) return []
  const out = new Map<string, PermissionDenial>()
  for (const d of raw) {
    const toolName = typeof d === 'object' && d !== null && typeof (d as { tool_name?: unknown }).tool_name === 'string' ? (d as { tool_name: string }).tool_name : undefined
    if (toolName && !out.has(toolName)) out.set(toolName, { toolName, input: (d as { tool_input?: unknown }).tool_input ?? null })
  }
  return [...out.values()]
}

export class RunRepository {
  constructor(private readonly orm: Orm) {}

  async create(run: NewRun): Promise<void> {
    await this.orm.insert(runs).values({
      id: run.id,
      name: run.name,
      kind: run.kind,
      cwd: run.cwd,
      status: run.status,
      pipelineId: run.pipelineId ?? null,
      signatureId: run.signatureId ?? null,
      priority: run.priority ?? 0,
      provider: run.provider ?? null
    })
  }

  async get(id: string): Promise<RunSummary | undefined> {
    const [row] = await this.orm.select().from(runs).where(eq(runs.id, id))
    return row ? toSummary(row) : undefined
  }

  async list(limit: number): Promise<RunSummary[]> {
    const rows = await this.orm.select().from(runs).orderBy(desc(runs.createdAt)).limit(limit)
    return rows.map(toSummary)
  }

  async update(id: string, patch: RunPatch): Promise<void> {
    if (Object.keys(patch).length === 0) return
    await this.orm.update(runs).set(patch).where(eq(runs.id, id))
  }

  /** Removes the run with its events and human requests (cascade). */
  async delete(id: string): Promise<void> {
    await this.orm.delete(runs).where(eq(runs.id, id))
  }

  /** Runs in a final status that ended (or were created, if they never ran) before the date. */
  async finishedBefore(date: Date): Promise<string[]> {
    const rows = await this.orm
      .select({ id: runs.id })
      .from(runs)
      .where(and(inArray(runs.status, [...FINAL_STATUSES]), lt(sql`coalesce(${runs.endedAt}, ${runs.createdAt})`, date)))
    return rows.map((r) => r.id)
  }

  async launchSpec(id: string): Promise<unknown> {
    const [row] = await this.orm.select({ spec: runs.launchSpec }).from(runs).where(eq(runs.id, id))
    return row?.spec ?? undefined
  }

  async result(id: string): Promise<unknown> {
    const [row] = await this.orm.select({ result: runs.result }).from(runs).where(eq(runs.id, id))
    return row?.result ?? undefined
  }

  /** Oldest queued run of a kind, lower priority values first. */
  async nextQueued(kind: RunKind): Promise<RunSummary | undefined> {
    const [row] = await this.orm
      .select()
      .from(runs)
      .where(and(eq(runs.kind, kind), eq(runs.status, 'queued')))
      .orderBy(asc(runs.priority), asc(runs.createdAt))
      .limit(1)
    return row ? toSummary(row) : undefined
  }

  async countByStatus(kind: RunKind, status: RunStatus): Promise<number> {
    const [row] = await this.orm.select({ n: count() }).from(runs).where(and(eq(runs.kind, kind), eq(runs.status, status)))
    return row?.n ?? 0
  }

  /** Most recent run for a signature, if any. */
  async latestForSignature(signatureId: string): Promise<RunSummary | undefined> {
    const [row] = await this.orm.select().from(runs).where(eq(runs.signatureId, signatureId)).orderBy(desc(runs.createdAt)).limit(1)
    return row ? toSummary(row) : undefined
  }

  async isSessionCreated(id: string): Promise<boolean> {
    const [row] = await this.orm.select({ created: runs.sessionCreated }).from(runs).where(eq(runs.id, id))
    return row?.created ?? false
  }

  async nextSeq(runId: string): Promise<number> {
    const [row] = await this.orm
      .select({ max: sql<number | null>`max(${runEvents.seq})` })
      .from(runEvents)
      .where(eq(runEvents.runId, runId))
    return (row?.max ?? 0) + 1
  }

  async appendEvent(runId: string, seq: number, payload: unknown): Promise<void> {
    const type = typeof payload === 'object' && payload !== null && 'type' in payload ? String((payload as { type: unknown }).type) : 'unknown'
    await this.orm.insert(runEvents).values({ runId, seq, type, payload })
  }

  async events(runId: string, afterSeq = 0): Promise<RunEventRecord[]> {
    const rows = await this.orm
      .select()
      .from(runEvents)
      .where(and(eq(runEvents.runId, runId), gt(runEvents.seq, afterSeq)))
      .orderBy(runEvents.seq)
    return rows.map((r) => ({ runId: r.runId, seq: r.seq, type: r.type, payload: r.payload, createdAt: r.createdAt.toISOString() }))
  }

  /** Runs still marked running were left behind by a previous app session (spec section 4). */
  async interruptOrphans(): Promise<number> {
    const rows = await this.orm
      .update(runs)
      .set({ status: 'interrupted', endedAt: new Date() })
      .where(eq(runs.status, 'running'))
      .returning({ id: runs.id })
    return rows.length
  }

  async createHumanRequest(runId: string, question: string): Promise<void> {
    await this.orm.insert(humanRequests).values({ runId, question })
  }

  async pendingHumanRequest(runId: string): Promise<{ id: string; question: string; answer: string | null } | undefined> {
    const [row] = await this.orm
      .select({ id: humanRequests.id, question: humanRequests.question, answer: humanRequests.answer })
      .from(humanRequests)
      .where(and(eq(humanRequests.runId, runId), isNull(humanRequests.answeredAt)))
      .orderBy(desc(humanRequests.createdAt))
      .limit(1)
    return row
  }

  async answerHumanRequests(runId: string, answer: string): Promise<void> {
    await this.orm
      .update(humanRequests)
      .set({ answer, answeredAt: new Date() })
      .where(and(eq(humanRequests.runId, runId), isNull(humanRequests.answeredAt)))
  }
}
