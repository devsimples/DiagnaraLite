import { describe, expect, it } from 'vitest'
import { defaultModelFromSettings } from '../src/main/claude/settings'

describe('defaultModelFromSettings', () => {
  it('reads the model the engineer set in Claude Code settings', () => {
    expect(defaultModelFromSettings('{ "model": "claude-opus-5-5", "effortLevel": "xhigh" }')).toBe('claude-opus-5-5')
  })

  it('returns null when the settings have no usable model', () => {
    expect(defaultModelFromSettings('{ "effortLevel": "high" }')).toBeNull()
    expect(defaultModelFromSettings('{ "model": 42 }')).toBeNull()
    expect(defaultModelFromSettings('not json')).toBeNull()
  })
})
