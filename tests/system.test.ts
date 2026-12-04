import { describe, expect, it } from 'vitest'
import { extractMarked, parseClaudeVersion, isVersionAtLeast } from '../src/main/system/detect'

describe('extractMarked', () => {
  it('reads the value between markers even with shell noise around it', () => {
    expect(extractMarked('motd\n__LITE_BEGIN__/a:/b__LITE_END__\nbye')).toBe('/a:/b')
  })
  it('returns undefined without markers', () => {
    expect(extractMarked('nothing here')).toBeUndefined()
  })
})

describe('parseClaudeVersion', () => {
  it('reads the semver from claude --version', () => {
    expect(parseClaudeVersion('2.1.327 (Claude Code)\n')).toBe('2.1.327')
  })
  it('returns undefined for unexpected output', () => {
    expect(parseClaudeVersion('command not found')).toBeUndefined()
  })
})

describe('isVersionAtLeast', () => {
  it('compares dotted versions numerically', () => {
    expect(isVersionAtLeast('2.1.327', '2.1.259')).toBe(true)
    expect(isVersionAtLeast('2.1.99', '2.1.259')).toBe(false)
    expect(isVersionAtLeast('3.0.0', '2.9.999')).toBe(true)
    expect(isVersionAtLeast('2.1.259', '2.1.259')).toBe(true)
  })
})

describe('loginShellEnv', () => {
  it('keeps the inherited environment on Windows, where there is no login shell to ask', async () => {
    const { loginShellEnv } = await import('../src/main/system/detect')
    const env = await loginShellEnv({ platform: 'win32', env: { Path: 'C:\\bin', FOO: '1' } })
    expect(env).toEqual({ Path: 'C:\\bin', FOO: '1' })
  })
})

describe('pathFromEnv', () => {
  it('reads PATH from env output, which every shell prints joined by colons, fish included', async () => {
    const { pathFromEnv } = await import('../src/main/system/detect')
    const out = 'motd\n__LITE_BEGIN__\nHOME=/home/me\nPATH=/usr/local/bin:/usr/bin:/bin\nSHELL=/usr/bin/fish\n__LITE_END__\n'
    expect(pathFromEnv(out)).toBe('/usr/local/bin:/usr/bin:/bin')
  })

  it('returns undefined without markers or without PATH', async () => {
    const { pathFromEnv } = await import('../src/main/system/detect')
    expect(pathFromEnv('nothing')).toBeUndefined()
    expect(pathFromEnv('__LITE_BEGIN__\nHOME=/h\n__LITE_END__')).toBeUndefined()
  })
})
