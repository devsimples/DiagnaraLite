// Validates a pipeline YAML and saves it as a draft, or updates the draft with the same name. Never activates.
// Usage: npx tsx scripts/pipeline-draft.mts <file.yaml> [--check]
// --check only validates. Exit code 1 on validation errors.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveAccess } from '../src/main/access/profiles.ts'
import { loadCatalog } from '../src/main/catalog/catalog.ts'
import { databaseUrl } from '../src/main/config.ts'
import { openDatabase } from '../src/main/db/client.ts'
import { PipelineRepository } from '../src/main/pipelines/repo.ts'
import { parsePipelineYaml } from '../src/main/pipelines/schema.ts'
import { checkPipelineSource } from '../src/main/pipelines/source-check.ts'

const [file, flag] = process.argv.slice(2)
if (!file) {
  console.error('usage: npx tsx scripts/pipeline-draft.mts <file.yaml> [--check]')
  process.exit(2)
}
const yaml = readFileSync(file, 'utf8')
const parsed = parsePipelineYaml(yaml)
if (!parsed.ok) {
  for (const e of parsed.errors) console.error(`invalid: ${e.path}: ${e.message}`)
  process.exit(1)
}
const pipeline = parsed.pipeline

// The names in workspace, access.repos and access.profiles must exist in catalog.yaml, or investigations fail to start.
const appRoot = resolve(import.meta.dirname, '..')
const catalog = loadCatalog(resolve(appRoot, 'catalog.yaml'), process.env.HOME ?? '')
if (!catalog.ok) {
  for (const e of catalog.errors) console.error(`invalid catalog.yaml: ${e.path}: ${e.message}`)
  process.exit(1)
}
// The log source must exist in Settings > Log sources and the query must fit its provider (spec 002).
const sourceErrors = checkPipelineSource(pipeline, catalog.catalog)
if (sourceErrors.length) {
  for (const e of sourceErrors) console.error(`invalid: ${e.path}: ${e.message}`)
  process.exit(1)
}
const apps = catalog.catalog.apps
const missing = [pipeline.workspace, ...pipeline.access.repos].filter((n): n is string => Boolean(n) && !apps[n!])
if (missing.length) {
  console.error(`invalid: not in catalog.yaml: ${missing.join(', ')}`)
  process.exit(1)
}
const access = resolveAccess(catalog.catalog, pipeline.access)
if (!access.ok) {
  console.error(`invalid: ${access.error}`)
  process.exit(1)
}
console.log(`valid: ${pipeline.name} · ${pipeline.source.query} · mcp: ${access.mcp.map((m) => m.key).join(', ') || 'none'} · profiles: ${access.profiles.map((p) => p.name).join(', ') || 'none'} · every ${pipeline.source.intervalMs / 1000}s · investigation: ${pipeline.investigation ? (pipeline.investigation.auto ? 'automatic' : 'manual, from the board') : 'no'}`)
if (flag === '--check') process.exit(0)

const db = openDatabase(databaseUrl())
try {
  const repo = new PipelineRepository(db.orm)
  const existing = (await repo.list()).find((p) => p.name === pipeline.name)
  if (existing && existing.status !== 'draft') {
    console.error(`pipeline ${pipeline.name} is ${existing.status}; pause it in the app before changing it`)
    process.exit(1)
  }
  const saved = existing ? await repo.update(existing.id, yaml) : await repo.create(yaml)
  console.log(`saved draft ${saved.name} (${saved.id}). Open Pipelines in the app to review and activate it.`)
} finally {
  await db.close()
}
