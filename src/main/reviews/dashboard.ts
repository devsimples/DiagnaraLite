import type { DashboardDefinition } from '../sources/datadog/metrics'

/** A metric query of a dashboard widget, still with its template variables. */
export interface DashboardQuery {
  source: string
  query: string
}

export interface TemplateValue {
  name: string
  prefix: string | null
  value: string
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The metric queries of every widget, groups included, each query once. Log, trace and other data sources are skipped:
 * outside production most info logs are dropped before indexing, so log counts mislead (ADR 0011).
 */
export function extractMetricQueries(dashboard: DashboardDefinition): DashboardQuery[] {
  const out: DashboardQuery[] = []
  const seen = new Set<string>()
  const add = (source: string, query: unknown) => {
    if (typeof query !== 'string' || !query.trim() || seen.has(query)) return
    seen.add(query)
    out.push({ source, query })
  }
  const visit = (widgets: unknown) => {
    if (!Array.isArray(widgets)) return
    for (const widget of widgets) {
      const def = isObject(widget) ? widget.definition : undefined
      if (!isObject(def)) continue
      visit(def.widgets)
      const title = typeof def.title === 'string' && def.title.trim() ? def.title.trim() : String(def.type ?? 'widget')
      // Most widgets have a list of requests; some (scatterplot) have an object of them.
      const requests = Array.isArray(def.requests) ? def.requests : isObject(def.requests) ? Object.values(def.requests) : []
      for (const request of requests) {
        if (!isObject(request)) continue
        add(title, request.q)
        if (!Array.isArray(request.queries)) continue
        for (const q of request.queries) {
          if (isObject(q) && (q.data_source === undefined || q.data_source === 'metrics')) add(title, q.query)
        }
      }
    }
  }
  visit(dashboard.widgets)
  return out
}

/** Values of the dashboard's template variables, with the environment one set to `env` when given. */
export function templateValues(dashboard: DashboardDefinition, envVariable: string, env: string | null): TemplateValue[] {
  const vars: TemplateValue[] = (dashboard.template_variables ?? []).flatMap((v) => {
    if (!v.name) return []
    const fallback = v.defaults?.[0] ?? v.default ?? '*'
    return [{ name: v.name, prefix: v.prefix ?? null, value: v.name === envVariable && env ? env : fallback }]
  })
  if (env && !vars.some((v) => v.name === envVariable)) vars.push({ name: envVariable, prefix: envVariable, value: env })
  return vars
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Replaces `$name.value` with the value and `$name` with `prefix:value`, like Datadog does. A wildcard variable
 * drops out of its scope, and a scope left empty becomes `*`.
 */
export function applyTemplateVariables(query: string, vars: TemplateValue[]): string {
  let out = query
  // Longest names first, so `$env` does not eat the start of `$environment`.
  for (const v of [...vars].sort((a, b) => b.name.length - a.name.length)) {
    const name = escape(v.name)
    out = out.replace(new RegExp(`\\$${name}\\.value(?![\\w])`, 'g'), v.value)
    const full = v.value === '*' ? '*' : v.prefix ? `${v.prefix}:${v.value}` : v.value
    out = out.replace(new RegExp(`\\$${name}(?![\\w.])`, 'g'), full)
  }
  return out.replace(/\{([^{}]*)\}/g, (_m, inner: string) => {
    const parts = inner.split(',').map((p) => p.trim())
    const kept = parts.filter((p) => p !== '*' && p !== '')
    return `{${kept.length ? kept.join(',') : '*'}}`
  })
}
