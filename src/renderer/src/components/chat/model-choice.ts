import type { ClaudeEffort } from '@shared/runs'
import { modelLabel } from '../format'

export interface ModelChoice {
  /** Alias passed to `--model`; empty means the Claude Code default. */
  model: string
  effort: ClaudeEffort | ''
}

/** Aliases always start the newest version of the family. The exact id shows once the session reports it. */
export const MODEL_OPTIONS: { value: string; label: string; hint: string }[] = [
  { value: 'opus', label: 'Opus', hint: 'Most capable, for hard investigations' },
  { value: 'sonnet', label: 'Sonnet', hint: 'Fast and capable, for most work' },
  { value: 'haiku', label: 'Haiku', hint: 'Fastest and lightest on the plan quota' }
]

export const EFFORT_LABELS: Record<ClaudeEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

/** Text of the model button: the model, then the effort when one was chosen. */
export function choiceLabel(choice: ModelChoice, defaultModel?: string): string {
  const model = MODEL_OPTIONS.find((o) => o.value === choice.model)?.label ?? (choice.model || (defaultModel ? modelLabel(defaultModel) : 'Default'))
  return choice.effort ? `${model} · ${EFFORT_LABELS[choice.effort]}` : model
}
