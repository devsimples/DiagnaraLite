import { NEWRELIC_REGIONS, type LogSourceTestResult, type NewRelicEventType, type NewRelicFieldKey, type NewRelicRegion } from '@shared/log-sources'
import type { LogEvent } from '@shared/signals'
import { SourceError } from '../errors'
import { requestJson } from '../http'
import type { PollParams, PollResult } from '../datadog/poll-script'
import { mapNewRelicRow } from './map'
import { NRQL_LIMIT, buildNrql } from './nrql'

export interface NewRelicOptions {
  region: NewRelicRegion
  accountId: number
  userKey: string
  eventType: NewRelicEventType
  fields?: Partial<Record<NewRelicFieldKey, string>>
  /** Overrides the region's NerdGraph URL, for tests. */
  graphqlUrl?: string
}

const QUERY = `query($accountId: Int!, $nrql: Nrql!) {
  actor { account(id: $accountId) { id name nrql(query: $nrql, timeout: 60) { results } } }
}`

interface GraphResponse {
  data?: { actor?: { account?: { name?: string; nrql?: { results?: Record<string, unknown>[] } | null } | null } } | null
  errors?: { message?: string }[]
}

const KEY_PROBLEM = /api.?key|unauthori[sz]ed|forbidden|authenticat|credential/i
const ACCOUNT_PROBLEM = /account/i

/** Polls New Relic through NerdGraph with NRQL and a User key (spec 002, D4). No Claude involved. */
export class NewRelicSource {
  private readonly url: string

  constructor(private readonly opts: NewRelicOptions) {
    this.url = opts.graphqlUrl ?? NEWRELIC_REGIONS[opts.region].graphqlUrl
  }

  /** NRQL has no cursor: a full page is followed by another query from its last timestamp, skipping ids already read. */
  async poll(params: PollParams): Promise<PollResult> {
    const events: LogEvent[] = []
    const seen = new Set<string>()
    let from = params.from
    let pages = 0
    let full = false
    do {
      const rows = await this.nrql(buildNrql({ eventType: this.opts.eventType, where: params.query, from, to: params.to }))
      for (const row of rows) {
        const event = mapNewRelicRow(row, this.opts.eventType, this.opts.fields)
        if (seen.has(event.id)) continue
        seen.add(event.id)
        events.push(event)
      }
      full = rows.length >= NRQL_LIMIT
      const last = rows.at(-1)
      if (full && last) from = new Date(Number(last.timestamp)).toISOString()
      pages++
    } while (full && pages < params.maxPages)
    return { events, truncated: full, warnings: [] }
  }

  async test(): Promise<LogSourceTestResult> {
    try {
      const { rows, account } = await this.run(`SELECT count(*) FROM ${this.opts.eventType} SINCE 5 minutes ago`)
      const count = Number(rows[0]?.count ?? 0)
      return { state: 'connected', detail: `Account ${account ?? this.opts.accountId}: ${count} ${this.opts.eventType} events in the last 5 minutes.` }
    } catch (error) {
      if (error instanceof SourceError) return { state: error.state, detail: error.message }
      throw error
    }
  }

  private async nrql(nrql: string): Promise<Record<string, unknown>[]> {
    return (await this.run(nrql)).rows
  }

  private async run(nrql: string): Promise<{ rows: Record<string, unknown>[]; account?: string }> {
    const secrets = [this.opts.userKey]
    const res = await requestJson(this.url, { method: 'POST', headers: { 'api-key': this.opts.userKey }, body: { query: QUERY, variables: { accountId: this.opts.accountId, nrql } } }, secrets)
    if (res.status === 401 || res.status === 403) throw new SourceError('invalid_keys', 'New Relic refused the User key. Check the key and the region.')
    if (res.status >= 400) throw new SourceError('error', `New Relic answered ${res.status}: ${res.snippet}`)
    const body = (res.body ?? {}) as GraphResponse
    const messages = (body.errors ?? []).map((e) => e.message ?? '').filter(Boolean)
    const account = body.data?.actor?.account
    if (messages.some((m) => KEY_PROBLEM.test(m))) throw new SourceError('invalid_keys', 'New Relic refused the User key. Check the key and the region.')
    if (account === null || (!account?.nrql && messages.some((m) => ACCOUNT_PROBLEM.test(m)))) {
      throw new SourceError('missing_permission', `New Relic cannot open account ${this.opts.accountId}. Check the Account ID and that the key's user has access to it.`)
    }
    if (!account?.nrql) throw new SourceError('error', `New Relic could not run the query: ${messages.join('; ') || res.snippet}`)
    return { rows: account.nrql.results ?? [], ...(account.name ? { account: account.name } : {}) }
  }
}
