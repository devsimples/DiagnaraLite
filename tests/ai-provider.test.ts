import { describe, expect, it } from 'vitest'
import { isValidProviderCommand, pipelineWarnings, readOnlyReason } from '@shared/ai-provider'

describe('pipelineWarnings', () => {
  it('lists the investigation options GitHub Copilot ignores', () => {
    expect(pipelineWarnings('copilot', 'orders-service', { maxBudgetUsd: 2, userHooks: true })).toEqual([
      'orders-service: max_budget_usd is ignored',
      'orders-service: user_hooks is ignored'
    ])
  })

  it('says nothing when the provider supports every option', () => {
    expect(pipelineWarnings('claude-code', 'orders-service', { maxBudgetUsd: 2, userHooks: true })).toEqual([])
  })

  it('says nothing for a pipeline that only watches', () => {
    expect(pipelineWarnings('copilot', 'orders-service', undefined)).toEqual([])
  })
})

describe('readOnlyReason', () => {
  it('lets a run of the active provider continue', () => {
    expect(readOnlyReason({ provider: 'claude-code' }, 'claude-code')).toBeNull()
  })

  it('lets a queued run that has no provider yet continue', () => {
    expect(readOnlyReason({ provider: null }, 'copilot')).toBeNull()
  })

  it('makes a run of the other provider read-only and says how to continue it', () => {
    expect(readOnlyReason({ provider: 'claude-code' }, 'copilot')).toBe(
      'Started with Claude Code. Switch to Claude Code in Settings, AI provider, to continue it.'
    )
  })
})

/** The command goes to `which` and `spawn` without a shell: a bare name on PATH or an absolute path. */
describe('isValidProviderCommand', () => {
  it.each(['claude', 'copilot', 'claude-beta', '/Users/me/.local/bin/claude', '/Applications/My Tools/copilot'])('accepts %s', (c) => {
    expect(isValidProviderCommand(c)).toBe(true)
  })

  it.each(['', 'bin/claude', './claude', 'claude --yolo', '~/bin/claude', '/bin/claude\n'])('rejects %j', (c) => {
    expect(isValidProviderCommand(c)).toBe(false)
  })
})
