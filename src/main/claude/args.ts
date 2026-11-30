import type { ClaudeEffort } from '@shared/runs'

export type { ClaudeEffort }

/** Everything needed to start or resume one headless Claude Code session. */
export interface ClaudeSessionSpec {
  sessionId: string
  /** `start` creates the session with `--session-id`; `resume` continues it with `--resume`. */
  mode: 'start' | 'resume'
  cwd: string
  /** Display name shown in `/resume`. Only applied when the session is created. */
  name?: string
  model?: string
  effort?: ClaudeEffort
  maxTurns?: number
  maxBudgetUsd?: number
  jsonSchema?: object
  mcpConfigPaths?: string[]
  appendSystemPromptFile?: string
  allowedTools?: string[]
  addDirs?: string[]
  /** Set explicitly for unattended runs; the engineer's default mode may be more permissive. */
  permissionMode?: 'acceptEdits' | 'auto' | 'manual' | 'dontAsk' | 'plan'
  /** Deny anything that would need a human approval instead of waiting for one. */
  permissionPromptsNone?: boolean
  /** User hooks are off unless a pipeline turns them back on (ADR 0002). */
  userHooks?: boolean
}

/** `--replay-user-messages` echoes stdin messages on stdout, so the chat history includes what the engineer wrote. */
const STREAM_FLAGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages']

export function buildClaudeArgs(spec: ClaudeSessionSpec): string[] {
  const args = [...STREAM_FLAGS]

  if (spec.mode === 'start') {
    args.push('--session-id', spec.sessionId)
    if (spec.name) args.push('--name', spec.name)
  } else {
    args.push('--resume', spec.sessionId)
  }

  if (!spec.userHooks) args.push('--settings', JSON.stringify({ disableAllHooks: true }))
  if (spec.model) args.push('--model', spec.model)
  if (spec.effort) args.push('--effort', spec.effort)
  if (spec.maxTurns !== undefined) args.push('--max-turns', String(spec.maxTurns))
  if (spec.maxBudgetUsd !== undefined) args.push('--max-budget-usd', String(spec.maxBudgetUsd))
  if (spec.jsonSchema) args.push('--json-schema', JSON.stringify(spec.jsonSchema))
  for (const path of spec.mcpConfigPaths ?? []) args.push('--mcp-config', path)
  if (spec.appendSystemPromptFile) args.push('--append-system-prompt-file', spec.appendSystemPromptFile)
  if (spec.allowedTools?.length) args.push('--allowedTools', spec.allowedTools.join(','))
  for (const dir of spec.addDirs ?? []) args.push('--add-dir', dir)
  if (spec.permissionMode) args.push('--permission-mode', spec.permissionMode)
  if (spec.permissionPromptsNone) args.push('--permission-prompts', 'none')

  return args
}

const LIST_KEYS = ['allowedTools', 'mcpConfigPaths', 'addDirs'] as const

/** Later parts win, except list flags, which are joined without repeats. */
export function mergeSessionSpecs(...parts: [...Partial<ClaudeSessionSpec>[], ClaudeSessionSpec]): ClaudeSessionSpec {
  const merged = Object.assign({}, ...parts) as ClaudeSessionSpec
  for (const key of LIST_KEYS) {
    const values = [...new Set(parts.flatMap((p) => p[key] ?? []))]
    if (values.length) merged[key] = values
    else delete merged[key]
  }
  return merged
}
