import { describe, expect, it } from 'vitest'
import { choiceLabel } from '../src/renderer/src/components/chat/model-choice'

describe('choiceLabel', () => {
  it('names the default model from the Claude Code settings when none is chosen', () => {
    expect(choiceLabel({ model: '', effort: '' }, 'claude-opus-5-5')).toBe('Opus 5.5')
  })

  it('names the chosen alias and adds the chosen effort', () => {
    expect(choiceLabel({ model: 'sonnet', effort: '' }, 'claude-opus-5-5')).toBe('Sonnet')
    expect(choiceLabel({ model: 'haiku', effort: 'xhigh' })).toBe('Haiku · Extra high')
    expect(choiceLabel({ model: '', effort: 'low' })).toBe('Default · Low')
  })
})
