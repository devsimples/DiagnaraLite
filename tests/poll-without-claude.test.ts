import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '..')
const SRC = join(ROOT, 'src')

/**
 * Everything the poll path loads must stay away from Claude: polling never spends tokens (spec 002, D0).
 * The review pre-check follows the same rule (ADR 0011).
 */
const ROOTS = [
  join(SRC, 'main/pipelines/poller.ts'),
  join(SRC, 'main/pipelines/service.ts'),
  join(SRC, 'main/reviews/precheck.ts'),
  join(SRC, 'main/reviews/schedule.ts'),
  ...filesUnder(join(SRC, 'main/sources'))
]

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : path.endsWith('.ts') ? [path] : []
  })
}

function resolveImport(from: string, spec: string): string | undefined {
  const base = spec.startsWith('@shared/') ? join(SRC, 'shared', spec.slice('@shared/'.length)) : spec.startsWith('.') ? resolve(dirname(from), spec) : undefined
  if (!base) return undefined
  return [`${base}.ts`, join(base, 'index.ts'), base].find((p) => existsSync(p) && statSync(p).isFile())
}

/** Every file reachable from the roots, with the bare modules each one imports. */
function walk(): { files: Set<string>; modules: Map<string, string[]> } {
  const files = new Set<string>()
  const modules = new Map<string, string[]>()
  const queue = [...ROOTS]
  while (queue.length) {
    const file = queue.pop() as string
    if (files.has(file)) continue
    files.add(file)
    const text = readFileSync(file, 'utf8')
    const specs = [...text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1] as string)
    for (const spec of specs) {
      const target = resolveImport(file, spec)
      if (target) queue.push(target)
      else modules.set(relative(ROOT, file), [...(modules.get(relative(ROOT, file)) ?? []), spec])
    }
  }
  return { files, modules }
}

describe('the poll path', () => {
  const { files, modules } = walk()

  it('reaches the sources it is meant to load', () => {
    const rel = [...files].map((f) => relative(ROOT, f))
    expect(rel).toEqual(
      expect.arrayContaining([
        'src/main/sources/registry.ts',
        'src/main/sources/datadog/rest.ts',
        'src/main/sources/newrelic/nerdgraph.ts',
        'src/main/sources/datadog/metrics.ts',
        'src/main/reviews/dashboard.ts'
      ])
    )
  })

  it('never loads the Claude runtime', () => {
    const claude = [...files].map((f) => relative(ROOT, f)).filter((f) => f.startsWith('src/main/claude/') || f.startsWith('src/main/runs/') || f.startsWith('src/main/investigations/'))
    expect(claude).toEqual([])
  })

  it('never starts a process', () => {
    const spawning = [...modules.entries()].filter(([, specs]) => specs.some((s) => s === 'child_process' || s === 'node:child_process'))
    expect(spawning).toEqual([])
  })
})
