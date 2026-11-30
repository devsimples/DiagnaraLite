import type { DryRunResult, DryRunSample } from '@shared/pipelines'
import type { LogEvent, SignatureSummary } from '@shared/signals'
import { mergeContinuations } from '../dedup/continuations'
import { fingerprint } from '../dedup/fingerprint'
import type { SignatureGroup, SignatureStore } from '../signatures/store'
import type { PollParams, PollResult } from '../sources/datadog/poll-script'
import type { PipelineRepository, SourceCursor } from './repo'
import type { Pipeline } from './schema'

/** Logs can be indexed late. Each window re-reads this much of the previous one and skips ids already seen. */
export const OVERLAP_MS = 2 * 60 * 1000
const PAGE_LIMIT = 1000
const MAX_PAGES = 5
const BASELINE_MAX_PAGES = 10

/** Anything that can return error logs for a query and window. The Datadog MCP client implements it. */
export interface LogSource {
  poll(params: PollParams): Promise<PollResult>
}

export interface TickResult {
  eventsFetched: number
  created: SignatureSummary[]
  regressions: SignatureSummary[]
}

export function group(events: LogEvent[], pipeline: Pipeline): SignatureGroup[] {
  const groups = new Map<string, SignatureGroup>()
  for (const event of events) {
    const fp = fingerprint(event, pipeline.dedup)
    const existing = groups.get(fp.hash)
    if (existing) existing.events.push(event)
    else
      groups.set(fp.hash, {
        fingerprint: fp.hash,
        normalizedMessage: fp.normalizedMessage,
        service: event.service,
        env: event.env,
        errorKind: event.errorKind,
        events: [event]
      })
  }
  return [...groups.values()]
}

/** One procedural poll of a pipeline source, without Claude (spec section 4). */
export class Poller {
  constructor(
    private readonly repo: PipelineRepository,
    private readonly store: SignatureStore,
    private readonly sourceFor: (source: Pipeline['source']) => LogSource
  ) {}

  async tick(pipelineId: string, now: Date): Promise<TickResult> {
    const pipeline = await this.repo.definition(pipelineId)
    const cursor = await this.repo.cursor(pipelineId)
    const tickId = await this.repo.startTick(pipelineId, now)

    const from = cursor ? new Date(new Date(cursor.lastTs).getTime() - OVERLAP_MS) : new Date(now.getTime() - pipeline.source.lookbackMs)
    let result: PollResult
    try {
      result = await this.sourceFor(pipeline.source).poll({
        query: pipeline.source.query,
        from: from.toISOString(),
        to: now.toISOString(),
        pageLimit: PAGE_LIMIT,
        maxPages: MAX_PAGES
      })
    } catch (error) {
      await this.repo.finishTick(tickId, { eventsFetched: 0, newSignatures: 0, error: error instanceof Error ? error.message : String(error) })
      throw error
    }

    const seen = new Set(cursor?.seenIds ?? [])
    const fresh = result.events.filter((e) => !seen.has(e.id))
    const { created, regressions } = await this.store.ingest(pipelineId, group(mergeContinuations(fresh), pipeline), { baseline: false })

    const lastEventTs = result.events.reduce((max, e) => Math.max(max, new Date(e.ts).getTime()), 0)
    const windowEnd = result.truncated && lastEventTs > 0 ? lastEventTs : now.getTime()
    const keepFrom = windowEnd - OVERLAP_MS
    // The next window starts at keepFrom, so only ids from there on can be read again.
    const seenIds = result.events.filter((e) => new Date(e.ts).getTime() >= keepFrom).map((e) => e.id)
    await this.repo.setCursor(pipelineId, {
      lastTs: new Date(windowEnd).toISOString(),
      seenIds,
      ...(cursor?.baselineDoneAt ? { baselineDoneAt: cursor.baselineDoneAt } : {})
    })
    await this.repo.finishTick(tickId, { eventsFetched: fresh.length, newSignatures: created.length })
    return { eventsFetched: fresh.length, created, regressions }
  }

  /**
   * Reads the window like a tick and groups it the same way, but writes nothing: no signature, tick or cursor (story 004).
   * Like every poll it goes straight to the log source, without Claude (spec 002, D0).
   */
  async preview(pipelineId: string, pipeline: Pipeline, now: Date, lookbackMs: number): Promise<DryRunResult> {
    const from = new Date(now.getTime() - lookbackMs)
    const result = await this.sourceFor(pipeline.source).poll({ query: pipeline.source.query, from: from.toISOString(), to: now.toISOString(), pageLimit: PAGE_LIMIT, maxPages: MAX_PAGES })
    const groups = group(mergeContinuations(result.events), pipeline)
    const known = await this.store.statusesOf(groups.map((g) => g.fingerprint))
    const samples = groups
      .map(
        (g): DryRunSample => ({
          service: g.service,
          env: g.env,
          errorKind: g.errorKind,
          normalizedMessage: g.normalizedMessage,
          occurrences: g.events.length,
          stackFrames: g.events[0]?.stack.length ?? 0,
          known: known.get(g.fingerprint) ?? null
        })
      )
      .sort((a, b) => Number(a.known !== null) - Number(b.known !== null) || b.occurrences - a.occurrences)
    return {
      pipelineId,
      connection: pipeline.source.connection,
      from: from.toISOString(),
      to: now.toISOString(),
      ranAt: new Date().toISOString(),
      eventsFetched: result.events.length,
      truncated: result.truncated,
      warnings: result.warnings,
      newSignatures: samples.filter((s) => s.known === null).length,
      knownSignatures: samples.filter((s) => s.known !== null).length,
      samples: samples.slice(0, 5)
    }
  }

  /** Records the baseline window once (ADR 0004), then marks the pipeline active. */
  async activate(pipelineId: string): Promise<void> {
    const pipeline = await this.repo.definition(pipelineId)
    const cursor = await this.repo.cursor(pipelineId)
    if (pipeline.baseline && !cursor?.baselineDoneAt) {
      const since = new Date(pipeline.baseline.since)
      const result = await this.sourceFor(pipeline.source).poll({
        query: pipeline.source.query,
        from: new Date(since.getTime() - pipeline.baseline.windowMs).toISOString(),
        to: since.toISOString(),
        pageLimit: PAGE_LIMIT,
        maxPages: BASELINE_MAX_PAGES
      })
      await this.store.ingest(pipelineId, group(mergeContinuations(result.events), pipeline), { baseline: true })
      const next: SourceCursor = cursor ? { ...cursor, baselineDoneAt: new Date().toISOString() } : { lastTs: since.toISOString(), seenIds: [], baselineDoneAt: new Date().toISOString() }
      await this.repo.setCursor(pipelineId, next)
    }
    await this.repo.setStatus(pipelineId, 'active')
  }
}
