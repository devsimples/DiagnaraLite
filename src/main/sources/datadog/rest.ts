import { DATADOG_SITES, type DatadogSite, type LogSourceTestResult } from '@shared/log-sources'
import type { LogEvent } from '@shared/signals'
import { SourceError } from '../errors'
import { requestJson } from '../http'
import { mapDatadogLog } from './map'
import type { PollParams, PollResult } from './poll-script'

/** An API key with an application key, or a personal access token (bearer, no API key). */
export type DatadogApiOptions = ({ apiKey: string; appKey: string } | { pat: string }) & {
  site: DatadogSite
  /** Overrides the site's API host, for tests. */
  baseUrl?: string
}

interface SearchResponse {
  data?: unknown[]
  meta?: { page?: { after?: string }; warnings?: { title?: string; code?: string }[] }
}

const TOKEN_REFUSED = 'Datadog refused the personal access token. Check that it is active, not expired, and from this site.'
const PERMISSION_HINT = 'Datadog refused the application key. Check that it is valid and has the logs_read_data scope.'

/** Polls Datadog logs through the REST API with an API key and an application key (spec 002, D3). No Claude involved. */
export class DatadogApiSource {
  private readonly base: string

  constructor(private readonly opts: DatadogApiOptions) {
    this.base = opts.baseUrl ?? `https://${DATADOG_SITES[opts.site].apiHost}`
  }

  async poll(params: PollParams): Promise<PollResult> {
    const events: LogEvent[] = []
    const warnings: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const body = await this.search({ query: params.query, from: params.from, to: params.to }, { limit: params.pageLimit, ...(cursor ? { cursor } : {}) })
      for (const w of body.meta?.warnings ?? []) warnings.push(w.title ?? w.code ?? 'warning')
      for (const item of body.data ?? []) events.push(mapDatadogLog(item))
      cursor = body.meta?.page?.after
      pages++
    } while (cursor && pages < params.maxPages)
    return { events, truncated: Boolean(cursor), warnings }
  }

  /**
   * Validates the API key, then runs the smallest search the application key allows (spec 002, section 8).
   * A personal access token has no API key to validate: the search alone tells a refused token (401) from a missing scope (403).
   */
  async test(): Promise<LogSourceTestResult> {
    try {
      if (!('pat' in this.opts)) {
        const validate = await requestJson(`${this.base}/api/v1/validate`, { method: 'GET', headers: { 'dd-api-key': this.opts.apiKey } }, this.secrets())
        if (validate.status === 401 || validate.status === 403) return { state: 'invalid_keys', detail: 'Datadog refused the API key. Check the key and the site.' }
        if (validate.status >= 400) return { state: 'error', detail: `Datadog answered ${validate.status} to the API key check: ${validate.snippet}` }
      }
      const res = await this.searchRaw({ query: '*', from: 'now-5m', to: 'now' }, { limit: 1 })
      if ('pat' in this.opts && res.status === 401) return { state: 'invalid_keys', detail: TOKEN_REFUSED }
      if (res.status === 401 || res.status === 403) return { state: 'missing_permission', detail: this.permissionHint() }
      if (res.status >= 400) return { state: 'error', detail: `Datadog answered ${res.status} to the log search: ${res.snippet}` }
      const limit = res.headers.get('x-ratelimit-limit')
      const period = res.headers.get('x-ratelimit-period')
      return { state: 'connected', detail: `Log search works.${limit && period ? ` Search limit: ${limit} requests per ${period} s.` : ''}` }
    } catch (error) {
      if (error instanceof SourceError) return { state: error.state, detail: error.message }
      throw error
    }
  }

  private async search(filter: { query: string; from: string; to: string }, page: { limit: number; cursor?: string }): Promise<SearchResponse> {
    const res = await this.searchRaw(filter, page)
    if (res.status === 401) throw new SourceError('invalid_keys', 'pat' in this.opts ? TOKEN_REFUSED : 'Datadog refused the keys. Check them in Settings > Log sources.')
    if (res.status === 403) throw new SourceError('missing_permission', this.permissionHint())
    if (res.status >= 400) throw new SourceError('error', `Datadog answered ${res.status} to the log search: ${res.snippet}`)
    return (res.body ?? {}) as SearchResponse
  }

  private searchRaw(filter: { query: string; from: string; to: string }, page: { limit: number; cursor?: string }) {
    return requestJson(
      `${this.base}/api/v2/logs/events/search`,
      { method: 'POST', headers: this.authHeaders(), body: { filter, page, sort: 'timestamp' } },
      this.secrets()
    )
  }

  /** A personal access token goes as a bearer token and needs no API key; the pair goes in the Datadog headers. */
  private authHeaders(): Record<string, string> {
    if ('pat' in this.opts) return { authorization: `Bearer ${this.opts.pat}` }
    return { 'dd-api-key': this.opts.apiKey, 'dd-application-key': this.opts.appKey }
  }

  private permissionHint(): string {
    return 'pat' in this.opts ? 'Datadog refused the personal access token for log search. Give it the logs_read_data scope.' : PERMISSION_HINT
  }

  private secrets(): string[] {
    return 'pat' in this.opts ? [this.opts.pat] : [this.opts.apiKey, this.opts.appKey]
  }
}
