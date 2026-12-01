import { DATADOG_SITES, type DatadogSite } from '@shared/log-sources'
import { SourceError } from '../errors'
import { requestJson, type HttpResult } from '../http'

/** Same credentials as the log source: an API key with an application key, or a personal access token. */
export type DatadogMetricsOptions = ({ apiKey: string; appKey: string } | { pat: string }) & {
  site: DatadogSite
  baseUrl?: string
}

/** One series of a metric query: its scope and the non-null values, oldest first. */
export interface MetricSeries {
  scope: string
  points: number[]
}

/** Only the parts of a dashboard definition the pre-check reads. */
export interface DashboardDefinition {
  title?: string
  widgets?: unknown[]
  template_variables?: { name?: string; prefix?: string | null; default?: string | null; defaults?: string[] }[]
}

interface QueryResponse {
  series?: { scope?: string; pointlist?: [number, number | null][] }[]
}

interface AggregateResponse {
  data?: { buckets?: { computes?: Record<string, number> }[] }
}

/**
 * Reads dashboards, metrics and log counts for the review pre-check (ADR 0011). Plain REST with the log source keys:
 * no Claude and no MCP, like the poll (ADR 0003).
 */
export class DatadogMetricsApi {
  private readonly base: string

  constructor(private readonly opts: DatadogMetricsOptions) {
    this.base = opts.baseUrl ?? `https://${DATADOG_SITES[opts.site].apiHost}`
  }

  async dashboard(id: string): Promise<DashboardDefinition> {
    const res = await requestJson(`${this.base}/api/v1/dashboard/${encodeURIComponent(id)}`, { method: 'GET', headers: this.authHeaders() }, this.secrets())
    if (res.status === 404) throw new SourceError('error', `Datadog has no dashboard '${id}' on this site`)
    this.check(res, 'dashboards_read', 'the dashboard read')
    return (res.body ?? {}) as DashboardDefinition
  }

  async queryMetrics(query: string, from: Date, to: Date): Promise<MetricSeries[]> {
    const params = new URLSearchParams({ from: String(Math.floor(from.getTime() / 1000)), to: String(Math.floor(to.getTime() / 1000)), query })
    const res = await requestJson(`${this.base}/api/v1/query?${params.toString()}`, { method: 'GET', headers: this.authHeaders() }, this.secrets())
    this.check(res, 'timeseries_query', 'the metric query')
    return ((res.body as QueryResponse | undefined)?.series ?? []).map((s) => ({
      scope: s.scope ?? '*',
      points: (s.pointlist ?? []).map((p) => p[1]).filter((v): v is number => typeof v === 'number')
    }))
  }

  async countLogs(query: string, from: Date, to: Date): Promise<number> {
    const res = await requestJson(
      `${this.base}/api/v2/logs/analytics/aggregate`,
      { method: 'POST', headers: this.authHeaders(), body: { compute: [{ aggregation: 'count' }], filter: { query, from: from.toISOString(), to: to.toISOString() } } },
      this.secrets()
    )
    this.check(res, 'logs_read_data', 'the log count')
    const buckets = (res.body as AggregateResponse | undefined)?.data?.buckets ?? []
    return buckets.reduce((sum, b) => sum + (b.computes?.c0 ?? 0), 0)
  }

  private check(res: HttpResult, scope: string, what: string): void {
    if (res.status === 401) throw new SourceError('invalid_keys', 'Datadog refused the keys. Check them in Settings > Log sources.')
    if (res.status === 403) {
      const key = 'pat' in this.opts ? 'personal access token' : 'application key'
      throw new SourceError('missing_permission', `Datadog refused ${what}. Give the ${key} the ${scope} scope.`)
    }
    if (res.status >= 400) throw new SourceError('error', `Datadog answered ${res.status} to ${what}: ${res.snippet}`)
  }

  private authHeaders(): Record<string, string> {
    if ('pat' in this.opts) return { authorization: `Bearer ${this.opts.pat}` }
    return { 'dd-api-key': this.opts.apiKey, 'dd-application-key': this.opts.appKey }
  }

  private secrets(): string[] {
    return 'pat' in this.opts ? [this.opts.pat] : [this.opts.apiKey, this.opts.appKey]
  }
}
