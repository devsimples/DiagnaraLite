import type { AiProviderId } from './ai-provider'
import type { Verdict } from './verdict'

export const RUN_STATUSES = ['queued', 'running', 'waiting_human', 'completed', 'needs_attention', 'failed', 'cancelled', 'interrupted'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export const FINAL_STATUSES: readonly RunStatus[] = ['completed', 'needs_attention', 'failed', 'cancelled', 'interrupted']

export type RunKind = 'investigation' | 'general_chat' | 'review'

/** Values of Claude Code's `--effort` flag, lowest first. */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number]

export interface RunSummary {
  id: string
  name: string
  kind: RunKind
  status: RunStatus
  cwd: string
  pipelineId: string | null
  signatureId: string | null
  startedAt: string | null
  endedAt: string | null
  costUsd: number | null
  turns: number | null
  error: string | null
  /** True while a claude process for this run is alive. */
  live: boolean
  /** Investigation verdict from the last result, when it followed the schema. */
  verdict: Verdict | null
  /** Tools denied during the last turn, because nobody could approve them (spec D6). */
  permissionDenials: PermissionDenial[]
  /** Ticket recorded by link_ticket. */
  linkedTicketKey: string | null
  /** Full model id Claude Code reported when the session started. Null until then. */
  model: string | null
  /** `--effort` the run was started with. Null means the Claude Code default. */
  effort: ClaudeEffort | null
  /** AI provider the run started with. Null while queued. Runs of another provider than the active one are read-only (story 003). */
  provider: AiProviderId | null
}

export interface PermissionDenial {
  toolName: string
  input: unknown
}

export interface RunEventRecord {
  runId: string
  seq: number
  type: string
  payload: unknown
  createdAt: string
}

export interface StartRunInput {
  prompt: string
  cwd?: string
  name?: string
  model?: string
  effort?: ClaudeEffort
}
