import type { Verdict } from './verdict'

/** One error log event as returned by the Datadog poll script. */
export interface LogEvent {
  id: string
  ts: string
  service: string | null
  env: string | null
  status: string | null
  errorKind: string | null
  errorMessage: string
  logger: string | null
  traceId: string | null
  /** First frames of the stack trace, as text lines. */
  stack: string[]
}

export const SIGNATURE_STATUSES = [
  'baseline',
  'new',
  'investigating',
  'triaged',
  'ticketed',
  'not_a_bug',
  'duplicate',
  'ignored',
  'resolved',
  'regression',
  /** A review finding that lacks part of the evidence bar (ADR 0011). */
  'suspected',
  /** A review finding whose query went silent on a build with its fix. */
  'quiet'
] as const
export type SignatureStatus = (typeof SIGNATURE_STATUSES)[number]

/**
 * Statuses the engineer may move a card to. The app manages the others: `investigating` follows the runs,
 * `ticketed` comes from link_ticket, `baseline` and `regression` from the poll.
 */
export const MOVABLE_STATUSES = ['new', 'triaged', 'resolved', 'ignored', 'not_a_bug', 'duplicate'] as const satisfies readonly SignatureStatus[]
export type MovableStatus = (typeof MOVABLE_STATUSES)[number]

/** Columns of the error board, left to right. Baseline signatures live in an optional extra column. */
export const BOARD_COLUMNS: { title: string; statuses: SignatureStatus[] }[] = [
  { title: 'New', statuses: ['new', 'regression', 'suspected'] },
  { title: 'Investigating', statuses: ['investigating'] },
  { title: 'Triaged', statuses: ['triaged'] },
  { title: 'Ticketed', statuses: ['ticketed'] },
  { title: 'Closed', statuses: ['resolved', 'quiet', 'ignored', 'not_a_bug', 'duplicate'] }
]

export interface SignatureSummary {
  id: string
  /** `log` for errors the poll found, `finding` for what a review reported (ADR 0011). */
  kind: 'log' | 'finding'
  fingerprint: string
  service: string | null
  env: string | null
  errorKind: string | null
  normalizedMessage: string
  occurrences: number
  /** When Lite recorded the card. `firstSeen` is when the error first happened. */
  createdAt: string
  firstSeen: string
  lastSeen: string
  baseline: boolean
  status: SignatureStatus
  firstPipelineId: string | null
  jiraKey: string | null
  /** Occurrences per minute over the last hour, oldest first. */
  recentHits: number[]
  /** Result of the last finished investigation. */
  verdict: Verdict | null
  /** Most recent investigation run, finished or not. */
  latestRunId: string | null
}
