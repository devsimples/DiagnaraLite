import { describe, expect, it } from 'vitest'
import { buildClaudeArgs, mergeSessionSpecs } from '../src/main/claude/args'

const base = { sessionId: '11111111-2222-3333-4444-555555555555', cwd: '/tmp/x' }

describe('buildClaudeArgs', () => {
  it('starts a new headless stream-json session with the id and name chosen by Lite', () => {
    const args = buildClaudeArgs({ ...base, mode: 'start', name: 'aaa-pos-deploy · 2026-11-17 21:40' })
    expect(args.slice(0, 7)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages'])
    expect(args).toEqual(expect.arrayContaining(['--session-id', base.sessionId]))
    expect(args).toEqual(expect.arrayContaining(['--name', 'aaa-pos-deploy · 2026-11-17 21:40']))
    expect(args).not.toContain('--resume')
  })

  it('resumes an existing session without --session-id or --name', () => {
    const args = buildClaudeArgs({ ...base, mode: 'resume', name: 'ignored' })
    expect(args).toEqual(expect.arrayContaining(['--resume', base.sessionId]))
    expect(args).not.toContain('--session-id')
    expect(args).not.toContain('--name')
  })

  it('disables user hooks by default and keeps them when asked', () => {
    const off = buildClaudeArgs({ ...base, mode: 'start' })
    expect(off).toEqual(expect.arrayContaining(['--settings', '{"disableAllHooks":true}']))
    const on = buildClaudeArgs({ ...base, mode: 'start', userHooks: true })
    expect(on).not.toContain('--settings')
  })

  it('maps limits, model, schema and permissions to flags', () => {
    const args = buildClaudeArgs({
      ...base,
      mode: 'start',
      model: 'opus',
      effort: 'high',
      maxTurns: 40,
      maxBudgetUsd: 3,
      jsonSchema: { type: 'object' },
      mcpConfigPaths: ['/tmp/lite-mcp.json'],
      appendSystemPromptFile: '/tmp/investigator.md',
      allowedTools: ['Read', 'mcp__datadog__*'],
      addDirs: ['/repos/a', '/repos/b'],
      permissionPromptsNone: true
    })
    const pairs = (flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []))
    expect(pairs('--model')).toEqual(['opus'])
    expect(pairs('--effort')).toEqual(['high'])
    expect(pairs('--max-turns')).toEqual(['40'])
    expect(pairs('--max-budget-usd')).toEqual(['3'])
    expect(pairs('--json-schema')).toEqual(['{"type":"object"}'])
    expect(pairs('--mcp-config')).toEqual(['/tmp/lite-mcp.json'])
    expect(pairs('--append-system-prompt-file')).toEqual(['/tmp/investigator.md'])
    expect(pairs('--allowedTools')).toEqual(['Read,mcp__datadog__*'])
    expect(pairs('--add-dir')).toEqual(['/repos/a', '/repos/b'])
    expect(pairs('--permission-prompts')).toEqual(['none'])
  })

  it('omits optional flags that were not set', () => {
    const args = buildClaudeArgs({ ...base, mode: 'start' })
    for (const flag of ['--model', '--effort', '--max-turns', '--json-schema', '--mcp-config', '--allowedTools', '--add-dir', '--permission-prompts']) {
      expect(args).not.toContain(flag)
    }
  })
})

describe('permission mode', () => {
  it('sets the permission mode explicitly when given', () => {
    const args = buildClaudeArgs({ ...base, mode: 'start', permissionMode: 'manual' })
    expect(args.slice(args.indexOf('--permission-mode'), args.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', 'manual'])
  })
})

describe('mergeSessionSpecs', () => {
  it('joins the list flags of every part and lets later parts win for the rest', () => {
    const merged = mergeSessionSpecs(
      { allowedTools: ['mcp__diagnara-lite__*'], mcpConfigPaths: ['/tmp/lite.json'], model: 'sonnet' },
      { allowedTools: ['mcp__datadog__*', 'mcp__diagnara-lite__*'], addDirs: ['/dev/b'], model: 'opus' },
      { ...base, mode: 'start' }
    )
    expect(merged).toEqual({
      ...base,
      mode: 'start',
      model: 'opus',
      allowedTools: ['mcp__diagnara-lite__*', 'mcp__datadog__*'],
      mcpConfigPaths: ['/tmp/lite.json'],
      addDirs: ['/dev/b']
    })
  })
})
