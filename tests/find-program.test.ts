import { describe, expect, it } from 'vitest'
import { findOnPath } from '../src/main/system/find-program'

const only = (...files: string[]) => (file: string) => files.includes(file)
/** Windows file names are case-insensitive, so `claude.EXE` from PATHEXT finds `claude.exe`. */
const onlyOnWindows = (...files: string[]) => (file: string) => files.some((f) => f.toLowerCase() === file.toLowerCase())

describe('findOnPath', () => {
  it('walks a POSIX PATH in order', () => {
    const env = { PATH: '/opt/a:/usr/local/bin:/usr/bin' }
    expect(findOnPath('claude', env, { platform: 'darwin', isExecutable: only('/usr/local/bin/claude', '/usr/bin/claude') })).toBe('/usr/local/bin/claude')
    expect(findOnPath('claude', env, { platform: 'linux', isExecutable: only() })).toBeUndefined()
  })

  it('tries the PATHEXT extensions on Windows, with ; as the separator', () => {
    const env = { Path: 'C:\\Tools;C:\\Users\\me\\.local\\bin', PATHEXT: '.COM;.EXE;.CMD' }
    expect(findOnPath('claude', env, { platform: 'win32', isExecutable: onlyOnWindows('C:\\Users\\me\\.local\\bin\\claude.exe') })).toBe('C:\\Users\\me\\.local\\bin\\claude.EXE')
    expect(findOnPath('docker', env, { platform: 'win32', isExecutable: only('C:\\Tools\\docker.CMD') })).toBe('C:\\Tools\\docker.CMD')
  })

  it('uses a name that already has an extension as is on Windows', () => {
    const env = { PATH: 'C:\\Tools', PATHEXT: '.EXE' }
    expect(findOnPath('claude.exe', env, { platform: 'win32', isExecutable: only('C:\\Tools\\claude.exe') })).toBe('C:\\Tools\\claude.exe')
  })

  it('falls back to the usual Windows extensions without PATHEXT', () => {
    expect(findOnPath('claude', { PATH: 'C:\\bin' }, { platform: 'win32', isExecutable: onlyOnWindows('C:\\bin\\claude.exe') })).toBe('C:\\bin\\claude.EXE')
  })

  it('skips empty PATH entries', () => {
    expect(findOnPath('claude', { PATH: '::/bin' }, { platform: 'linux', isExecutable: only('/bin/claude') })).toBe('/bin/claude')
  })
})

describe('findProgram', () => {
  it('resolves a relative path with a folder against the current folder instead of the PATH', async () => {
    const { findProgram } = await import('../src/main/system/find-program')
    const o = { platform: 'darwin' as const, cwd: '/home/me/project', isExecutable: only('/home/me/project/node_modules/.bin/claude') }
    expect(findProgram('node_modules/.bin/claude', { PATH: '/usr/bin' }, o)).toBe('/home/me/project/node_modules/.bin/claude')
  })

  it('tries the PATHEXT extensions for a Windows absolute path without one', async () => {
    const { findProgram } = await import('../src/main/system/find-program')
    const o = { platform: 'win32' as const, cwd: 'C:\\', isExecutable: onlyOnWindows('C:\\tools\\claude.exe') }
    expect(findProgram('C:\\tools\\claude', { PATHEXT: '.EXE' }, o)).toBe('C:\\tools\\claude.EXE')
  })

  it('walks the PATH for a bare name', async () => {
    const { findProgram } = await import('../src/main/system/find-program')
    expect(findProgram('claude', { PATH: '/bin' }, { platform: 'linux', cwd: '/x', isExecutable: only('/bin/claude') })).toBe('/bin/claude')
  })
})
