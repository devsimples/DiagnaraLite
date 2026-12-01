import { z } from 'zod'
import { CLAUDE_EFFORTS, type ClaudeEffort } from '@shared/runs'
import { accessSchema, duration, issuesToErrors, pipelineName, type PipelineAccess, type ValidationError } from '../pipelines/common-schema'
import { cronProblem } from './cron'

const DAY = 86_400_000

/**
 * YAML of a review pipeline (`kind: review`, ADR 0011): a scheduled pass over a dashboard that ends with findings.
 * Strict, so log-only blocks such as `investigation` or `dedup` are refused instead of ignored.
 */
export const reviewYamlSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal('review'),
    name: pipelineName,
    description: z.string().optional(),
    workspace: z.string().optional(),
    /** Five-field cron in the machine's time zone, like "0 8 * * MON". */
    schedule: z.string().superRefine((value, ctx) => {
      const problem = cronProblem(value)
      if (problem) ctx.addIssue({ code: 'custom', message: problem })
    }),
    window: z
      .object({
        /** Window of the first run. */
        initial: duration(3_600_000, '1h').default(7 * DAY),
        /** Upper bound when runs were missed. */
        max: duration(3_600_000, '1h').default(14 * DAY)
      })
      .strict()
      .default({ initial: 7 * DAY, max: 14 * DAY }),
    source: z
      .object({
        /** A Datadog key in the `log_sources` of catalog.yaml. The pre-check reads its API with the same keys. */
        connection: z.string().min(1, 'name the log source to read from, from Settings > Log sources'),
        /** Datadog dashboard id, as in /dashboard/<id>/. Its metric widgets are compared between runs. */
        dashboard: z.string().min(1).optional(),
        /** Values of the environment template variable; each one is compared on its own. Empty means the dashboard defaults. */
        envs: z.array(z.string().min(1)).default([]),
        env_variable: z.string().min(1).default('env')
      })
      .strict(),
    precheck: z
      .object({
        /** changes_only opens Claude only when something changed; always_review opens it on every run. */
        mode: z.enum(['changes_only', 'always_review']).default('changes_only'),
        thresholds: z
          .object({
            relative: z.number().positive().default(0.5),
            absolute: z.number().nonnegative().default(10)
          })
          .strict()
          .default({ relative: 0.5, absolute: 10 }),
        /** Metric queries compared on top of the dashboard ones. `$env` is replaced like a template variable. */
        metrics: z.array(z.object({ name: z.string().min(1), query: z.string().min(1) }).strict()).default([])
      })
      .strict()
      .default({ mode: 'changes_only', thresholds: { relative: 0.5, absolute: 10 }, metrics: [] }),
    review: z
      .object({
        prompt: z.string().min(1),
        skills: z.array(z.string()).default([]),
        model: z.string().optional(),
        effort: z.enum(CLAUDE_EFFORTS).optional(),
        max_turns: z.number().int().positive().optional(),
        /** Required: a review with subagents costs far more than one investigation. */
        max_budget_usd: z.number({ error: 'set max_budget_usd: a review can cost far more than an investigation' }).positive(),
        user_hooks: z.boolean().default(false),
        /** Lets the session split the work with Claude Code subagents (the Agent tool). */
        subagents: z.boolean().default(false)
      })
      .strict(),
    access: accessSchema,
    limits: z
      .object({ max_findings_per_run: z.number().int().positive().max(100).default(30) })
      .strict()
      .default({ max_findings_per_run: 30 })
  })
  .strict()
  .superRefine((y, ctx) => {
    if (!y.source.dashboard && y.precheck.metrics.length === 0 && y.precheck.mode === 'changes_only') {
      ctx.addIssue({
        code: 'custom',
        path: ['source', 'dashboard'],
        message: 'name a dashboard or add precheck.metrics, so the pre-check has something to compare; or set precheck.mode: always_review'
      })
    }
    if (y.window.initial > y.window.max) ctx.addIssue({ code: 'custom', path: ['window', 'initial'], message: 'must not be longer than window.max' })
  })

/** A validated review pipeline in the shape the app uses. */
export interface ReviewPipeline {
  kind: 'review'
  name: string
  description?: string
  workspace?: string
  schedule: string
  window: { initialMs: number; maxMs: number }
  source: { connection: string; dashboard?: string; envs: string[]; envVariable: string }
  precheck: {
    mode: 'changes_only' | 'always_review'
    thresholds: { relative: number; absolute: number }
    metrics: { name: string; query: string }[]
  }
  review: {
    prompt: string
    skills: string[]
    model?: string
    effort?: ClaudeEffort
    maxTurns?: number
    maxBudgetUsd: number
    userHooks: boolean
    subagents: boolean
  }
  access: PipelineAccess
  limits: { maxFindingsPerRun: number }
}

export type ReviewParseResult = { ok: true; review: ReviewPipeline } | { ok: false; errors: ValidationError[] }

/** Reads an already parsed YAML document whose `kind` is `review`. */
export function parseReviewDocument(raw: unknown): ReviewParseResult {
  const result = reviewYamlSchema.safeParse(raw)
  if (!result.success) {
    return {
      ok: false,
      errors: issuesToErrors(result.error.issues).flatMap((e) =>
        // A strict object reports every extra key in one issue; one error per key points the editor at each line.
        e.message.startsWith('Unrecognized key') ? unrecognized(e) : [e]
      )
    }
  }
  const y = result.data
  const r = y.review
  const review: ReviewPipeline = {
    kind: 'review',
    name: y.name,
    schedule: y.schedule.trim(),
    window: { initialMs: y.window.initial, maxMs: y.window.max },
    source: {
      connection: y.source.connection,
      envs: y.source.envs,
      envVariable: y.source.env_variable,
      ...(y.source.dashboard ? { dashboard: y.source.dashboard } : {})
    },
    precheck: { mode: y.precheck.mode, thresholds: y.precheck.thresholds, metrics: y.precheck.metrics },
    review: {
      prompt: r.prompt,
      skills: r.skills,
      maxBudgetUsd: r.max_budget_usd,
      userHooks: r.user_hooks,
      subagents: r.subagents,
      ...(r.model ? { model: r.model } : {}),
      ...(r.effort ? { effort: r.effort } : {}),
      ...(r.max_turns ? { maxTurns: r.max_turns } : {})
    },
    access: y.access,
    limits: { maxFindingsPerRun: y.limits.max_findings_per_run }
  }
  if (y.description) review.description = y.description
  if (y.workspace) review.workspace = y.workspace
  return { ok: true, review }
}

function unrecognized(e: ValidationError): ValidationError[] {
  const keys = [...e.message.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string)
  if (!keys.length) return [e]
  const prefix = e.path === '(root)' ? '' : `${e.path}.`
  return keys.map((key) => ({ path: `${prefix}${key}`, message: `not used by review pipelines` }))
}
