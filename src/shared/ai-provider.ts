/** The AI tools Lite can run sessions with. One is active at a time (story 003). Order is the order Settings shows. */
export const AI_PROVIDERS = ['claude-code', 'copilot'] as const
export type AiProviderId = (typeof AI_PROVIDERS)[number]

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  'claude-code': 'Claude Code',
  copilot: 'GitHub Copilot'
}

/** `not_supported`: installed, but Lite cannot run sessions with it yet (GitHub Copilot until story 003, slice C). */
export type ProviderState = 'checking' | 'ready' | 'not_installed' | 'too_old' | 'not_supported' | 'error'

/** One card of Settings > AI provider. */
export interface ProviderStatus {
  id: AiProviderId
  label: string
  state: ProviderState
  detail: string
  /** What Lite runs: the default name or the engineer's override. */
  command: string
  path?: string
  version?: string
  minimumVersion: string
  installCommand: string
  loginCommand?: string
  /** False when Lite cannot run sessions with it, so it cannot be chosen. */
  selectable: boolean
  /** The `model` in the provider's own settings, used by sessions started without one. */
  defaultModel?: string
}

/** What switching to a provider would change, for the confirmation dialog. */
export interface ProviderSwitchPreview {
  provider: AiProviderId
  /** Runs in the middle of a turn. While there is one, the switch is refused. */
  running: string[]
  /** Investigations waiting in the queue, which will start with the new provider. */
  queued: number
  /** Active pipelines with options the new provider ignores. */
  warnings: string[]
  /** Why the new provider cannot start sessions yet, when it cannot. */
  notReady?: string
}

export type CapabilitySupport = 'yes' | 'limited' | 'no'

/** What works with each provider. GitHub Copilot's column is the plan of story 003, slice C. */
export const PROVIDER_CAPABILITIES: { key: string; label: string; support: Record<AiProviderId, CapabilitySupport>; note?: Partial<Record<AiProviderId, string>> }[] = [
  { key: 'chat', label: 'Chat', support: { 'claude-code': 'yes', copilot: 'yes' } },
  { key: 'investigations', label: 'Investigations', support: { 'claude-code': 'yes', copilot: 'yes' } },
  { key: 'verdict', label: 'Structured verdict', support: { 'claude-code': 'yes', copilot: 'yes' }, note: { copilot: 'Through a Lite tool' } },
  { key: 'maxTurns', label: 'Max turns', support: { 'claude-code': 'yes', copilot: 'yes' }, note: { copilot: 'Enforced by Lite' } },
  { key: 'maxBudgetUsd', label: 'Max budget (USD)', support: { 'claude-code': 'yes', copilot: 'no' } },
  { key: 'cost', label: 'Cost tracking', support: { 'claude-code': 'yes', copilot: 'no' } },
  { key: 'usageLimit', label: 'Pause on usage limit', support: { 'claude-code': 'yes', copilot: 'limited' } },
  { key: 'sessionName', label: 'Session name in history', support: { 'claude-code': 'yes', copilot: 'no' } },
  { key: 'mcpListing', label: 'MCP server listing', support: { 'claude-code': 'yes', copilot: 'limited' } },
  { key: 'userHooks', label: 'Turn off user hooks', support: { 'claude-code': 'yes', copilot: 'no' } }
]

const supports = (provider: AiProviderId, key: string) => PROVIDER_CAPABILITIES.find((c) => c.key === key)?.support[provider] !== 'no'

/** Investigation options of a pipeline that the provider would ignore, as lines for the switch dialog and the Pipelines page. */
export function pipelineWarnings(provider: AiProviderId, pipelineName: string, investigation: { maxBudgetUsd?: number; userHooks: boolean } | undefined): string[] {
  if (!investigation) return []
  const warnings: string[] = []
  if (investigation.maxBudgetUsd !== undefined && !supports(provider, 'maxBudgetUsd')) warnings.push(`${pipelineName}: max_budget_usd is ignored`)
  if (investigation.userHooks && !supports(provider, 'userHooks')) warnings.push(`${pipelineName}: user_hooks is ignored`)
  return warnings
}

/**
 * A command the engineer typed in Settings: a bare program name found on PATH, or an absolute path.
 * It goes to `which` and `spawn` without a shell, so arguments, relative paths and `~` would not mean what they look like.
 */
export function isValidProviderCommand(command: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(command) || /^\/[^\0\n\r]+$/.test(command)
}

/** Why a run cannot be continued with the active provider, or null when it can. Queued runs have no provider yet. */
export function readOnlyReason(run: { provider: AiProviderId | null }, active: AiProviderId): string | null {
  if (!run.provider || run.provider === active) return null
  const label = AI_PROVIDER_LABELS[run.provider]
  return `Started with ${label}. Switch to ${label} in Settings, AI provider, to continue it.`
}
