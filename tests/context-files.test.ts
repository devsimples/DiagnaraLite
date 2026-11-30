import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  ContextFileConflict,
  ContextFileInvalid,
  contextFileSpecs,
  readContextFile,
  saveContextFile,
  validateContextFile,
  type ContextFileSpec
} from '../src/main/context/context-files'

let dir: string
let files: ContextFileSpec

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lite-context-'))
  files = { file: join(dir, 'CONTEXT.md'), example: join(dir, 'CONTEXT.example.md') }
  writeFileSync(files.example, '# Company context\n\n## Applications\n')
})

describe('readContextFile', () => {
  it('returns the file content and a version that changes with it', () => {
    writeFileSync(files.file, '# Acme\norders-service is orders-api\n')
    const a = readContextFile(files)
    expect(a).toMatchObject({ exists: true, content: '# Acme\norders-service is orders-api\n', path: files.file })
    writeFileSync(files.file, '# Acme\n')
    expect(readContextFile(files).version).not.toBe(a.version)
  })

  it('offers the example as a starting point when the file does not exist yet', () => {
    expect(readContextFile(files)).toMatchObject({ exists: false, content: '# Company context\n\n## Applications\n', version: null })
  })

  it('starts empty when there is no example either', () => {
    expect(readContextFile({ file: files.file, example: join(dir, 'missing.md') })).toMatchObject({ exists: false, content: '' })
  })
})

describe('saveContextFile', () => {
  it('writes the file when nobody changed it since it was read, and returns what is now on disk', () => {
    writeFileSync(files.file, 'old\n')
    const saved = saveContextFile(files, 'new\n', readContextFile(files).version)
    expect(readFileSync(files.file, 'utf8')).toBe('new\n')
    expect(saved).toEqual(readContextFile(files))
  })

  it('refuses to overwrite a change made on disk after the read, for example by a Claude session', () => {
    writeFileSync(files.file, 'old\n')
    const read = readContextFile(files)
    writeFileSync(files.file, 'edited by a session\n')
    expect(() => saveContextFile(files, 'mine\n', read.version)).toThrow(ContextFileConflict)
    expect(readFileSync(files.file, 'utf8')).toBe('edited by a session\n')
  })

  it('refuses to create the file when someone else created it first, naming the file', () => {
    writeFileSync(files.file, 'created elsewhere\n')
    expect(() => saveContextFile(files, 'mine\n', null)).toThrow(ContextFileConflict)
    expect(() => saveContextFile(files, 'mine\n', null)).toThrow(/^CONTEXT\.md changed on disk/)
  })

  it('creates the file the first time and leaves no temporary file behind', () => {
    saveContextFile(files, '# Acme\n', null)
    expect(readFileSync(files.file, 'utf8')).toBe('# Acme\n')
    expect(readdirSync(dir).sort()).toEqual(['CONTEXT.example.md', 'CONTEXT.md'])
  })

  it('refuses content the validator rejects and keeps the file as it was', () => {
    writeFileSync(files.file, 'ok\n')
    const strict: ContextFileSpec = { ...files, validate: (text) => (text.includes('bad') ? [{ path: 'apps', message: 'nope' }] : []) }
    const version = readContextFile(strict).version
    expect(() => saveContextFile(strict, 'bad\n', version)).toThrow(ContextFileInvalid)
    expect(() => saveContextFile(strict, 'bad\n', version)).toThrow(/apps: nope/)
    expect(readFileSync(files.file, 'utf8')).toBe('ok\n')
  })
})

describe('validateContextFile', () => {
  it('accepts anything when the file has no validator', () => {
    expect(validateContextFile(files, 'anything: [')).toEqual([])
  })
})

describe('contextFileSpecs', () => {
  const specs = contextFileSpecs(
    {
      companyContext: { file: '/app/CONTEXT.md', example: '/app/CONTEXT.example.md' },
      catalog: { file: '/app/catalog.yaml', example: '/app/catalog.example.yaml' }
    },
    '/Users/me'
  )

  it('covers CONTEXT.md and catalog.yaml', () => {
    expect(specs.context).toMatchObject({ file: '/app/CONTEXT.md', example: '/app/CONTEXT.example.md' })
    expect(specs.catalog).toMatchObject({ file: '/app/catalog.yaml', example: '/app/catalog.example.yaml' })
  })

  it('validates catalog.yaml with the same rules the pipelines use', () => {
    expect(validateContextFile(specs.catalog, 'apps:\n  orders-service:\n    repo: ~/dev/orders-service\n')).toEqual([])
    expect(validateContextFile(specs.catalog, 'apps:\n  orders-service:\n    datadog_service: orders-api\n')).toEqual([
      { path: 'apps.orders-service.repo', message: expect.any(String) }
    ])
    expect(validateContextFile(specs.catalog, 'apps: [')).toEqual([{ path: '(yaml)', message: expect.any(String) }])
  })

  it('accepts an empty catalog', () => {
    expect(validateContextFile(specs.catalog, '')).toEqual([])
  })
})
