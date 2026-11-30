import type { Catalog } from '@shared/catalog'
import { checkWhereClause } from '../sources/newrelic/nrql'
import type { Pipeline, ValidationError } from './schema'

/**
 * Checks the pipeline source against the catalog: the log source exists and the query fits its provider (spec 002, D5).
 * Old-format pipelines (`type: datadog_mcp`) need no catalog entry.
 */
export function checkPipelineSource(pipeline: Pipeline, catalog: Catalog): ValidationError[] {
  const s = pipeline.source
  if (s.implicitMcpServer) return newRelicOnly(s, 'Datadog')
  const entry = catalog.logSources[s.connection]
  if (!entry) {
    return [{ path: 'source.connection', message: `'${s.connection}' is not a log source of catalog.yaml; add it in Settings > Log sources` }]
  }
  if (entry.provider === 'datadog') return newRelicOnly(s, 'Datadog')
  const problem = checkWhereClause(s.query)
  return problem ? [{ path: 'source.query', message: problem }] : []
}

function newRelicOnly(s: Pipeline['source'], provider: string): ValidationError[] {
  const errors: ValidationError[] = []
  if (s.eventType) errors.push({ path: 'source.event_type', message: `event_type is only for New Relic sources, not ${provider}` })
  if (s.fields) errors.push({ path: 'source.fields', message: `fields is only for New Relic sources, not ${provider}` })
  return errors
}
