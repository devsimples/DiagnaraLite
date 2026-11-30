import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectProgram } from '../src/main/system/detect'

const fakeProgram = (output: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'lite-detect-'))
  const path = join(dir, 'copilot')
  writeFileSync(path, `#!/bin/sh\necho "${output}"\n`)
  chmodSync(path, 0o755)
  return { dir, path }
}

describe('detectProgram', () => {
  it('finds a program by absolute path and reads its version', async () => {
    const { path } = fakeProgram('GitHub Copilot CLI 1.0.90')
    expect(await detectProgram(path, process.env)).toEqual({ kind: 'found', path, version: '1.0.90' })
  })

  it('finds a program by name on the PATH it is given', async () => {
    const { dir, path } = fakeProgram('1.2.3')
    expect(await detectProgram('copilot', { ...process.env, PATH: `${dir}:/usr/bin:/bin` })).toEqual({ kind: 'found', path, version: '1.2.3' })
  })

  it('says what was tried when the program is missing', async () => {
    expect(await detectProgram('/nowhere/copilot', process.env)).toEqual({ kind: 'missing', detail: '/nowhere/copilot does not exist' })
    expect(await detectProgram('lite-no-such-program', { ...process.env, PATH: '/usr/bin:/bin' })).toEqual({ kind: 'missing', detail: "'lite-no-such-program' was not found in PATH" })
  })

  it('reports a version it cannot read as an error', async () => {
    const { path } = fakeProgram('hello')
    expect(await detectProgram(path, process.env)).toEqual({ kind: 'error', detail: `unrecognized version from ${path}: hello` })
  })
})
