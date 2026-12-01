import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { CLAUDE_EFFORTS, type ClaudeEffort } from '@shared/runs'
import { NEWRELIC_EVENT_TYPES, NEWRELIC_FIELD_KEYS, implicitSourceName, type NewRelicEventType, type NewRelicFieldKey } from '@shared/log-sources'
import { parseReviewDocument, type ReviewPipeline } from '../reviews/schema'
import { accessSchema, duration, issuesToErrors, pipelineName, type ValidationError } from './common-schema'

export { parseDuration, type ValidationError } from './common-schema'

export const DEDUP_FIELDS = ['service', 'env', 'error_kind', 'logger'] as const

/** YAML v1 as written by the engineer (spec section 5.1). */
export const pipelineYamlSchema = z.object({
  version: z.literal(1),
  /** Optional: pipelines without it watch logs. `review` pipelines have their own schema (ADR 0011). */
  kind: z.literal('log').optional(),
  name: pipelineName,
  description: z.string().optional(),
  workspace: z.string().optional(),
  source: z
    .object({
      /** Key in the `log_sources` of catalog.yaml (spec 002). */
      connection: z.string().min(1).optional(),
      /** Old format: the Datadog MCP server of Claude Code, polled with the Lite's own sign-in (ADR 0003). */
      type: z.literal('datadog_mcp').optional(),
      server: z.string().min(1).optional(),
      query: z.string().min(1, 'the log query is required'),
      interval: duration(30_000, '30s').default(120_000),
      lookback: duration(60_000, '1m').default(600_000),
      /** New Relic only. */
      event_type: z.enum(NEWRELIC_EVENT_TYPES).optional(),
      fields: z.partialRecord(z.enum(NEWRELIC_FIELD_KEYS), z.string().min(1)).optional()
    })
    .superRefine((s, ctx) => {
      if (s.connection && s.type) ctx.addIssue({ code: 'custom', path: ['type'], message: 'use either connection or type: datadog_mcp, not both' })
      if (!s.connection && !s.type) {
        ctx.addIssue({ code: 'custom', path: ['connection'], message: 'name the log source to read from, from Settings > Log sources' })
      }
    }),
  baseline: z
    .object({
      since: z.iso.datetime({ offset: true }),
      window: duration(60_000, '1m').default(86_400_000)
    })
    .optional(),
  dedup: z
    .object({
      fields: z.array(z.enum(DEDUP_FIELDS)).min(1).default(['service', 'env', 'error_kind']),
      stack_frames: z.number().int().min(0).max(20).default(3)
    })
    .default({ fields: ['service', 'env', 'error_kind'], stack_frames: 3 }),
  investigation: z
    .object({
      prompt: z.string().min(1),
      skills: z.array(z.string()).default([]),
      model: z.string().optional(),
      effort: z.enum(CLAUDE_EFFORTS).optional(),
      max_turns: z.number().int().positive().optional(),
      max_budget_usd: z.number().positive().optional(),
      user_hooks: z.boolean().default(false),
      /** Starts an investigation for every new error on its own. Off by default: the engineer clicks Investigate. */
      auto: z.boolean().default(false)
    })
    .optional(),
  access: accessSchema,
  limits: z
    .object({
      max_new_signatures_per_tick: z.number().int().positive().default(5)
    })
    .default({ max_new_signatures_per_tick: 5 })
})

/** Where a pipeline reads logs from. */
export interface PipelineSource {
  /** A `log_sources` key, or `mcp:<server>` for a pipeline in the old format. */
  connection: string
  /** Set for the old format (`type: datadog_mcp`): the Datadog MCP server of Claude Code. */
  implicitMcpServer?: string
  query: string
  intervalMs: number
  lookbackMs: number
  /** New Relic only. */
  eventType?: NewRelicEventType
  fields?: Partial<Record<NewRelicFieldKey, string>>
}

/** The validated pipeline in the shape the app uses. */
export interface Pipeline {
  name: string
  description?: string
  workspace?: string
  source: PipelineSource
  baseline?: { since: string; windowMs: number }
  dedup: { fields: (typeof DEDUP_FIELDS)[number][]; stackFrames: number }
  investigation?: {
    prompt: string
    skills: string[]
    model?: string
    effort?: ClaudeEffort
    maxTurns?: number
    maxBudgetUsd?: number
    userHooks: boolean
    /** Investigate new errors on their own. When false they only show on the board. */
    auto: boolean
  }
  access: { repos: string[]; mcp: string[]; profiles: string[]; tools: string[] }
  limits: { maxNewSignaturesPerTick: number }
}

export type ParseResult = { ok: true; pipeline: Pipeline } | { ok: false; errors: ValidationError[] }

function toSource(s: z.infer<typeof pipelineYamlSchema>['source']): PipelineSource {
  const common = {
    query: s.query,
    intervalMs: s.interval,
    lookbackMs: s.lookback,
    ...(s.event_type ? { eventType: s.event_type } : {}),
    ...(s.fields ? { fields: s.fields } : {})
  }
  if (s.connection) return { connection: s.connection, ...common }
  const server = s.server ?? 'datadog'
  return { connection: implicitSourceName(server), implicitMcpServer: server, ...common }
}

/** A log pipeline or a review pipeline, told apart by `kind`. */
export type AnyPipelineParseResult =
  | { ok: true; kind: 'log'; pipeline: Pipeline }
  | { ok: true; kind: 'review'; review: ReviewPipeline }
  | { ok: false; errors: ValidationError[] }

function readYaml(text: string): { ok: true; raw: unknown } | { ok: false; errors: ValidationError[] } {
  try {
    return { ok: true, raw: parseYaml(text) }
  } catch (error) {
    return { ok: false, errors: [{ path: '(yaml)', message: error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error) }] }
  }
}

const isReview = (raw: unknown) => typeof raw === 'object' && raw !== null && (raw as { kind?: unknown }).kind === 'review'

export function parseAnyPipelineYaml(text: string): AnyPipelineParseResult {
  const read = readYaml(text)
  if (!read.ok) return read
  if (isReview(read.raw)) {
    const r = parseReviewDocument(read.raw)
    return r.ok ? { ok: true, kind: 'review', review: r.review } : r
  }
  const r = parseLogDocument(read.raw)
  return r.ok ? { ok: true, kind: 'log', pipeline: r.pipeline } : r
}

/** A log pipeline. A review pipeline is refused with a pointer to its own parser. */
export function parsePipelineYaml(text: string): ParseResult {
  const read = readYaml(text)
  if (!read.ok) return read
  if (isReview(read.raw)) return { ok: false, errors: [{ path: 'kind', message: 'this is a review pipeline, which has no log query to poll' }] }
  return parseLogDocument(read.raw)
}

function parseLogDocument(raw: unknown): ParseResult {
  const result = pipelineYamlSchema.safeParse(raw)
  if (!result.success) return { ok: false, errors: issuesToErrors(result.error.issues) }
  const y = result.data
  const pipeline: Pipeline = {
    name: y.name,
    source: toSource(y.source),
    dedup: { fields: y.dedup.fields, stackFrames: y.dedup.stack_frames },
    access: y.access,
    limits: { maxNewSignaturesPerTick: y.limits.max_new_signatures_per_tick }
  }
  if (y.description) pipeline.description = y.description
  if (y.workspace) pipeline.workspace = y.workspace
  if (y.baseline) pipeline.baseline = { since: new Date(y.baseline.since).toISOString(), windowMs: y.baseline.window }
  if (y.investigation) {
    const i = y.investigation
    pipeline.investigation = {
      prompt: i.prompt,
      skills: i.skills,
      userHooks: i.user_hooks,
      auto: i.auto,
      ...(i.model ? { model: i.model } : {}),
      ...(i.effort ? { effort: i.effort } : {}),
      ...(i.max_turns ? { maxTurns: i.max_turns } : {}),
      ...(i.max_budget_usd ? { maxBudgetUsd: i.max_budget_usd } : {})
    }
  }
  return { ok: true, pipeline }
}
