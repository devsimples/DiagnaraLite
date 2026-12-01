import { describe, expect, it } from 'vitest'
import { PROVIDERS, notReadyReason, providerStatus } from '../src/main/providers/registry'

describe('notReadyReason', () => {
  it('is empty for a ready provider', () => {
    const ready = providerStatus(PROVIDERS['claude-code'], 'claude', { kind: 'found', path: '/c', version: '2.1.327' }, { experimental: false })
    expect(notReadyReason(ready)).toBeUndefined()
  })

  it('says why and where to fix it, in one sentence per part', () => {
    const copilot = providerStatus(PROVIDERS.copilot, 'copilot', { kind: 'found', path: '/c', version: '1.0.90' }, { experimental: true })
    expect(notReadyReason(copilot)).toBe('GitHub Copilot is not ready: GitHub Copilot 1.0.90 is installed. Lite cannot run sessions with it yet. See Settings, AI provider.')
    const missing = providerStatus(PROVIDERS['claude-code'], 'claude', { kind: 'missing', detail: "'claude' was not found in PATH" }, { experimental: false })
    expect(notReadyReason(missing)).toBe("Claude Code is not ready: 'claude' was not found in PATH. See Settings, AI provider.")
  })
})

describe('providerStatus', () => {
  it('reports Claude Code ready when the installed version is new enough', () => {
    const status = providerStatus(PROVIDERS['claude-code'], 'claude', { kind: 'found', path: '/u/.local/bin/claude', version: '2.1.327' }, { experimental: false })
    expect(status).toMatchObject({ id: 'claude-code', state: 'ready', detail: 'Claude Code 2.1.327', path: '/u/.local/bin/claude', version: '2.1.327', selectable: true })
  })

  it('reports a version below the minimum as too old', () => {
    const status = providerStatus(PROVIDERS['claude-code'], 'claude', { kind: 'found', path: '/c', version: '2.0.1' }, { experimental: false })
    expect(status).toMatchObject({ state: 'too_old', detail: 'Claude Code 2.0.1 is too old, 2.1.259 or newer is required' })
  })

  it('shows GitHub Copilot as installed but not supported yet, and not selectable', () => {
    const status = providerStatus(PROVIDERS.copilot, 'copilot', { kind: 'found', path: '/u/.local/bin/copilot', version: '1.0.90' }, { experimental: false })
    expect(status).toMatchObject({
      state: 'not_supported',
      detail: 'GitHub Copilot 1.0.90 is installed. Lite cannot run sessions with it yet.',
      selectable: false,
      loginCommand: 'copilot login',
      installCommand: 'curl -fsSL https://gh.io/copilot-install | bash'
    })
  })

  it('lets GitHub Copilot be chosen in experimental mode, still not ready', () => {
    const status = providerStatus(PROVIDERS.copilot, 'copilot', { kind: 'found', path: '/c', version: '1.0.90' }, { experimental: true })
    expect(status).toMatchObject({ state: 'not_supported', selectable: true })
  })

  it('reports a program that is not there as not installed, with what was tried', () => {
    const status = providerStatus(PROVIDERS.copilot, '/opt/copilot', { kind: 'missing', detail: '/opt/copilot does not exist' }, { experimental: false })
    expect(status).toMatchObject({ state: 'not_installed', detail: '/opt/copilot does not exist', command: '/opt/copilot' })
  })
})
