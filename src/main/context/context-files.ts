import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { ContextFile, ContextFileId, ContextProblem } from '@shared/context'
import { parseCatalog } from '../catalog/catalog'

/** A file that is part of the company context and can be edited in the app. */
export interface ContextFileSpec {
  /** The file kept by the engineer outside git. */
  file: string
  /** The committed example, the starting point when the file does not exist yet. */
  example: string
  /** Returns what is wrong with the content; an empty list means it can be saved. */
  validate?: (content: string) => ContextProblem[]
}

/** The editable files: CONTEXT.md, read by every session, and catalog.yaml, read by pipelines and investigations. */
export function contextFileSpecs(
  p: { companyContext: { file: string; example: string }; catalog: { file: string; example: string } },
  homeDir: string
): Record<ContextFileId, ContextFileSpec> {
  return {
    context: { ...p.companyContext },
    catalog: {
      ...p.catalog,
      validate: (text) => {
        const r = parseCatalog(text, homeDir)
        return r.ok ? [] : r.errors
      }
    }
  }
}

const versionOf = (content: string) => createHash('sha256').update(content).digest('hex')

export function readContextFile(spec: ContextFileSpec): ContextFile {
  if (!existsSync(spec.file)) {
    const content = existsSync(spec.example) ? readFileSync(spec.example, 'utf8') : ''
    return { path: spec.file, exists: false, content, version: null }
  }
  const content = readFileSync(spec.file, 'utf8')
  return { path: spec.file, exists: true, content, version: versionOf(content) }
}

export function validateContextFile(spec: ContextFileSpec, content: string): ContextProblem[] {
  return spec.validate?.(content) ?? []
}

/** The file changed on disk after the editor read it, for example because a Claude session edited it. */
export class ContextFileConflict extends Error {
  constructor(file: string) {
    super(`${basename(file)} changed on disk since you opened it. Reload to see the new version, then apply your edits again.`)
    this.name = 'ContextFileConflict'
  }
}

/** The content does not pass the file's validation, so saving it would break whoever reads the file. */
export class ContextFileInvalid extends Error {
  constructor(file: string, problems: ContextProblem[]) {
    super(`${basename(file)} was not saved: ${problems.map((p) => `${p.path}: ${p.message}`).join('; ')}`)
    this.name = 'ContextFileInvalid'
  }
}

/**
 * Writes the file. `expectedVersion` is the version the editor started from; null means the file did not exist.
 * Refuses when the file on disk is no longer that version, or when the content does not validate.
 */
export function saveContextFile(spec: ContextFileSpec, content: string, expectedVersion: string | null): ContextFile {
  const problems = validateContextFile(spec, content)
  if (problems.length) throw new ContextFileInvalid(spec.file, problems)
  if (readContextFile(spec).version !== expectedVersion) throw new ContextFileConflict(spec.file)
  // Write then rename, so a session starting meanwhile reads the old file or the new one, never half of it.
  const temp = `${spec.file}.${process.pid}.tmp`
  writeFileSync(temp, content)
  renameSync(temp, spec.file)
  return readContextFile(spec)
}
