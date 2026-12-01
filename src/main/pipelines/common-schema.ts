import { z } from 'zod'

/** Parts of the YAML shared by log and review pipelines. */

const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** "30s", "2m", "24h", "7d" in milliseconds. */
export function parseDuration(value: string): number | undefined {
  const match = /^(\d+)([smhd])$/.exec(value.trim())
  if (!match) return undefined
  const [, amount, unit] = match
  return Number(amount) * (UNITS[unit as string] ?? 0)
}

export const duration = (min: number, label: string) =>
  z.string().transform((value, ctx) => {
    const ms = parseDuration(value)
    if (ms === undefined) {
      ctx.addIssue({ code: 'custom', message: 'use a number followed by s, m, h or d, like 2m' })
      return z.NEVER
    }
    if (ms < min) {
      ctx.addIssue({ code: 'custom', message: `must be at least ${label}` })
      return z.NEVER
    }
    return ms
  })

export const pipelineName = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'use lowercase letters, numbers and dashes, 2 to 63 characters')

export const accessSchema = z
  .object({
    repos: z.array(z.string()).default([]),
    /** Keys in the `mcp_servers` of catalog.yaml: the MCP servers available to Lite this pipeline uses. */
    mcp: z.array(z.string()).default([]),
    /** Names in the `profiles` of catalog.yaml. Default profiles apply without being listed. */
    profiles: z.array(z.string()).default([]),
    tools: z.array(z.string()).default([])
  })
  .default({ repos: [], mcp: [], profiles: [], tools: [] })

export type PipelineAccess = z.infer<typeof accessSchema>

export interface ValidationError {
  path: string
  message: string
}

export const issuesToErrors = (issues: z.core.$ZodIssue[]): ValidationError[] =>
  issues.map((issue) => ({ path: issue.path.join('.') || '(root)', message: issue.message }))
