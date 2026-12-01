import type { PipelineStatus } from './pipelines'
import type { RunKind, RunStatus } from './runs'
import type { SignatureStatus } from './signals'
import type { Verdict } from './verdict'

export interface DashboardPipeline {
  id: string
  name: string
  status: PipelineStatus
  ticks24h: number
  failedTicks24h: number
  events24h: number
  newSignatures24h: number
  lastTickAt: string | null
  /** Error of the most recent tick, when it failed. */
  lastError: string | null
}

export interface DashboardAttentionRun {
  id: string
  name: string
  kind: RunKind
  status: RunStatus
  createdAt: string
}

/** Numbers for the home dashboard, computed in one go by the main process. */
export interface DashboardStats {
  generatedAt: string
  /** Signatures per status, all time. Missing statuses mean zero. */
  signatureStatuses: Partial<Record<SignatureStatus, number>>
  /** Error occurrences per hour over the last 24 hours, oldest first. Includes baseline signatures. */
  hourlyOccurrences: { start: string; count: number }[]
  /** Signatures first seen per local day over the last 14 days, oldest first. Baseline excluded. */
  dailyNewSignatures: { day: string; count: number }[]
  /** Services with the most occurrences in the last 24 hours, busiest first. */
  topServices: { service: string; occurrences: number; signatures: number }[]
  /** Latest verdict of each signature. */
  verdicts: Partial<Record<Verdict['verdict'], number>>
  /** Signatures with a linked ticket. */
  ticketed: number
  investigations: {
    statuses: Partial<Record<RunStatus, number>>
    /** Investigations created in the last 7 days. */
    last7d: number
  }
  /** Claude cost reported by every run, chats included. */
  costUsd: { last7d: number; last30d: number }
  /** Runs waiting for an answer or flagged for review, newest first. */
  attention: DashboardAttentionRun[]
  pipelines: DashboardPipeline[]
}
