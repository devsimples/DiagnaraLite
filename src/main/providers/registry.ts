import { AI_PROVIDER_LABELS, type AiProviderId, type ProviderStatus } from '@shared/ai-provider'
import { CliClaudeLauncher, type ClaudeLauncher } from '../claude/runtime'
import { MIN_CLAUDE_VERSION, isVersionAtLeast, type Detection } from '../system/detect'

/** What Lite knows about one AI provider (story 003). */
export interface ProviderAdapter {
  id: AiProviderId
  defaultCommand: string
  minimumVersion: string
  installCommand: string
  loginCommand?: string
  /** True once Lite can run sessions with it. GitHub Copilot arrives in story 003, slice C. */
  implemented: boolean
  launcher(path: string, env: NodeJS.ProcessEnv): ClaudeLauncher
}

export const PROVIDERS: Record<AiProviderId, ProviderAdapter> = {
  'claude-code': {
    id: 'claude-code',
    defaultCommand: 'claude',
    minimumVersion: MIN_CLAUDE_VERSION,
    installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    implemented: true,
    launcher: (path, env) => new CliClaudeLauncher(path, env)
  },
  copilot: {
    id: 'copilot',
    defaultCommand: 'copilot',
    // Earlier ACP sessions ran without the organization's managed settings (same minimum the Orca uses).
    minimumVersion: '1.0.88',
    installCommand: 'curl -fsSL https://gh.io/copilot-install | bash',
    loginCommand: 'copilot login',
    implemented: false,
    launcher: () => {
      throw new Error('Lite cannot run GitHub Copilot sessions yet')
    }
  }
}

/** The Settings card of a provider from what detection found. `experimental` lets an unfinished provider be chosen, for testing. */
export function providerStatus(adapter: ProviderAdapter, command: string, found: Detection, opts: { experimental: boolean }): ProviderStatus {
  const label = AI_PROVIDER_LABELS[adapter.id]
  const base = {
    id: adapter.id,
    label,
    command,
    minimumVersion: adapter.minimumVersion,
    installCommand: adapter.installCommand,
    ...(adapter.loginCommand ? { loginCommand: adapter.loginCommand } : {}),
    selectable: adapter.implemented || opts.experimental
  }
  if (found.kind !== 'found') return { ...base, state: found.kind === 'missing' ? 'not_installed' : 'error', detail: found.detail }
  const at = { path: found.path, version: found.version }
  if (!isVersionAtLeast(found.version, adapter.minimumVersion)) {
    return { ...base, ...at, state: 'too_old', detail: `${label} ${found.version} is too old, ${adapter.minimumVersion} or newer is required` }
  }
  if (!adapter.implemented) return { ...base, ...at, state: 'not_supported', detail: `${label} ${found.version} is installed. Lite cannot run sessions with it yet.` }
  return { ...base, ...at, state: 'ready', detail: `${label} ${found.version}` }
}

/** Why new sessions cannot start with this provider, or undefined when they can. Shown in the chat and the queue. */
export function notReadyReason(status: ProviderStatus): string | undefined {
  if (status.state === 'ready') return undefined
  return `${status.label} is not ready: ${status.detail.replace(/\.$/, '')}. See Settings, AI provider.`
}
