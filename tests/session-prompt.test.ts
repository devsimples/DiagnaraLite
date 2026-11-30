import { describe, expect, it } from 'vitest'
import { sessionPrompt } from '../src/main/app/session-prompt'

describe('sessionPrompt', () => {
  it('adds the company context for sessions outside the app folder, such as investigations in a repo', () => {
    const text = sessionPrompt({ rules: '# Session rules', companyContext: '# Acme\norders-service is orders-api', insideAppRoot: false })
    expect(text).toContain('# Session rules')
    expect(text).toContain('orders-service is orders-api')
  })

  it('leaves it out inside the app folder, where CLAUDE.md already imports it', () => {
    expect(sessionPrompt({ rules: '# Session rules', companyContext: '# Acme', insideAppRoot: true })).toBe('# Session rules')
  })

  it('works when there is no context file yet', () => {
    expect(sessionPrompt({ rules: '# Session rules', insideAppRoot: false })).toBe('# Session rules')
  })
})
