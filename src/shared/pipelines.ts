import type { SignatureStatus } from './signals'

export type PipelineStatus = 'draft' | 'active' | 'paused' | 'error'

export interface TickSummary {
  id: string
  startedAt: string
  finishedAt: string | null
  eventsFetched: number
  newSignatures: number
  error: string | null
}

export interface PipelineSummary {
  id: string
  /** `log` pipelines poll a query; `review` pipelines run a scheduled review (ADR 0011). */
  kind: 'log' | 'review'
  name: string
  status: PipelineStatus
  yaml: string
  description: string | null
  query: string | null
  /** The log source it reads from: a `log_sources` key, or `mcp:<server>` for the old format. */
  connection: string | null
  intervalMs: number | null
  /** Cron schedule of a review pipeline. */
  schedule: string | null
  lastTick: TickSummary | null
  /** Set by the scheduler for active pipelines. */
  nextRunAt: string | null
  /** A poll (log) or a review (review) of this pipeline is in progress right now. */
  running: boolean
  /** Investigations and review sessions of this pipeline that are queued, running or waiting for the engineer. */
  openRuns: number
  updatedAt: string
}

export interface PipelineValidation {
  ok: boolean
  errors: { path: string; message: string }[]
}

/** One error the dry run found in the window, grouped like the poll groups it. */
export interface DryRunSample {
  service: string | null
  env: string | null
  errorKind: string | null
  normalizedMessage: string
  occurrences: number
  /** Stack frames kept for the fingerprint. Zero often means the logs carry no stack. */
  stackFrames: number
  /** Status of the signature Lite already knows, or null when it would be new. */
  known: SignatureStatus | null
}

/** A poll of the pipeline's window that writes nothing and opens no investigation (story 004). */
export interface DryRunResult {
  pipelineId: string
  connection: string
  from: string
  to: string
  ranAt: string
  eventsFetched: number
  truncated: boolean
  warnings: string[]
  newSignatures: number
  knownSignatures: number
  /** Up to five, new ones first, most frequent first. */
  samples: DryRunSample[]
}

/** What the review card in the chat shows about a pipeline. */
export interface PipelineReview {
  pipeline: PipelineSummary
  /** What it does and may do, one plain sentence each. */
  lines: string[]
  /** What stops activation. */
  problems: string[]
  /** The last dry run since the app started, if any. */
  dryRun: DryRunResult | null
}
