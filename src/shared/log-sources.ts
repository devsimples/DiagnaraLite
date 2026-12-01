/**
 * Log sources: where pipelines read logs from without Claude (spec 002).
 * The catalog keeps the non-secret part; keys live encrypted on this machine and never reach the renderer.
 */

export const LOG_SOURCE_PROVIDERS = ['datadog', 'newrelic'] as const
export type LogSourceProviderId = (typeof LOG_SOURCE_PROVIDERS)[number]

/** Datadog sites with their API hosts (spec 002, D3) and web app hosts, for links to dashboards. */
export const DATADOG_SITES = {
  US1: { label: 'US1 (app.datadoghq.com)', apiHost: 'api.datadoghq.com', appHost: 'app.datadoghq.com' },
  US3: { label: 'US3 (us3.datadoghq.com)', apiHost: 'api.us3.datadoghq.com', appHost: 'us3.datadoghq.com' },
  US5: { label: 'US5 (us5.datadoghq.com)', apiHost: 'api.us5.datadoghq.com', appHost: 'us5.datadoghq.com' },
  EU1: { label: 'EU1 (app.datadoghq.eu)', apiHost: 'api.datadoghq.eu', appHost: 'app.datadoghq.eu' },
  AP1: { label: 'AP1 (ap1.datadoghq.com)', apiHost: 'api.ap1.datadoghq.com', appHost: 'ap1.datadoghq.com' },
  AP2: { label: 'AP2 (ap2.datadoghq.com)', apiHost: 'api.ap2.datadoghq.com', appHost: 'ap2.datadoghq.com' },
  UK1: { label: 'UK1 (uk1.datadoghq.com)', apiHost: 'api.uk1.datadoghq.com', appHost: 'uk1.datadoghq.com' },
  'US1-FED': { label: 'US1-FED (app.ddog-gov.com)', apiHost: 'api.ddog-gov.com', appHost: 'app.ddog-gov.com' }
} as const
export type DatadogSite = keyof typeof DATADOG_SITES
export const DATADOG_SITE_IDS = Object.keys(DATADOG_SITES) as DatadogSite[]

/** New Relic NerdGraph endpoints by region (spec 002, D4). */
export const NEWRELIC_REGIONS = {
  US: { label: 'US', graphqlUrl: 'https://api.newrelic.com/graphql' },
  EU: { label: 'EU', graphqlUrl: 'https://api.eu.newrelic.com/graphql' },
  JP: { label: 'JP', graphqlUrl: 'https://api.jp.newrelic.com/graphql' }
} as const
export type NewRelicRegion = keyof typeof NEWRELIC_REGIONS
export const NEWRELIC_REGION_IDS = Object.keys(NEWRELIC_REGIONS) as NewRelicRegion[]

export const NEWRELIC_EVENT_TYPES = ['Log', 'TransactionError'] as const
export type NewRelicEventType = (typeof NEWRELIC_EVENT_TYPES)[number]

/** LogEvent fields a New Relic pipeline can read from another attribute (`source.fields`). */
export const NEWRELIC_FIELD_KEYS = ['id', 'service', 'env', 'status', 'error_kind', 'error_message', 'logger', 'trace_id', 'stack'] as const
export type NewRelicFieldKey = (typeof NEWRELIC_FIELD_KEYS)[number]

export type DatadogAuth = 'api_keys' | 'pat' | 'mcp_oauth'

/** One `log_sources` entry of catalog.yaml, in the shape the app uses. */
export type LogSourceEntry =
  | { provider: 'datadog'; auth: 'api_keys'; site: DatadogSite; description?: string }
  /** Personal access token: one bearer token with scopes, no API key. */
  | { provider: 'datadog'; auth: 'pat'; site: DatadogSite; description?: string }
  | { provider: 'datadog'; auth: 'mcp_oauth'; mcpServer: string; description?: string }
  | { provider: 'newrelic'; region: NewRelicRegion; accountId: number; description?: string }

/** Secret fields per entry. Their values are stored under `log-source:<name>:<field>`. */
export function secretFieldsOf(entry: LogSourceEntry): string[] {
  if (entry.provider === 'datadog') return entry.auth === 'api_keys' ? ['api_key', 'app_key'] : entry.auth === 'pat' ? ['pat'] : []
  return ['user_key']
}

/** Lowercase letters, numbers and dashes, like pipeline names. Pipelines refer to a log source by it. */
export const LOG_SOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/

/** Name of the connection a pipeline in the old format (`type: datadog_mcp`) uses. A colon never appears in catalog keys. */
export const implicitSourceName = (mcpServer: string) => `mcp:${mcpServer}`

export type LogSourceState =
  | 'checking'
  | 'connected'
  | 'not_tested'
  | 'missing_keys'
  | 'invalid_keys'
  | 'missing_permission'
  | 'rate_limited'
  | 'unreachable'
  | 'sign_in_needed'
  | 'error'

export const LOG_SOURCE_STATE_LABELS: Record<LogSourceState, string> = {
  checking: 'Checking',
  connected: 'Connected',
  not_tested: 'Not tested',
  missing_keys: 'Missing keys',
  invalid_keys: 'Invalid keys',
  missing_permission: 'Missing permission',
  rate_limited: 'Rate limited',
  unreachable: 'Unreachable',
  sign_in_needed: 'Sign-in needed',
  error: 'Error'
}

/** States that stop pipelines from reading logs. */
export const isLogSourceDown = (state: LogSourceState) =>
  state === 'missing_keys' ||
  state === 'invalid_keys' ||
  state === 'missing_permission' ||
  state === 'rate_limited' ||
  state === 'unreachable' ||
  state === 'sign_in_needed' ||
  state === 'error'

/** A log source as Settings shows it. Never carries a key, only its last four characters. */
export interface LogSourceView {
  name: string
  entry: LogSourceEntry
  state: LogSourceState
  detail?: string
  /** ISO time of the last successful poll or test. */
  lastOkAt?: string
  /** Pipelines that read from it, by name. */
  pipelines: string[]
  /** From a pipeline in the old format, not from the catalog. */
  implicit: boolean
  /** Last four characters of each stored key, by field. */
  keyHints: Record<string, string>
}

/** What the Add and Edit forms send. Secret fields left out keep the stored value. */
export interface LogSourceInput {
  name: string
  entry: LogSourceEntry
  secrets: Record<string, string>
}

export interface LogSourceTestResult {
  state: LogSourceState
  detail: string
}

export interface ProviderInfo {
  id: LogSourceProviderId
  label: string
  description: string
  /** Shown above the form: where to create the keys and which permission they need. */
  setupHelp: string[]
}

/** The provider cards of the Add log source dialog. */
export const PROVIDER_INFO: Record<LogSourceProviderId, ProviderInfo> = {
  datadog: {
    id: 'datadog',
    label: 'Datadog',
    description: 'Log search through the Datadog API',
    setupHelp: [
      'Use a personal access token, or an API key with an application key, from Datadog Organization Settings.',
      'Give the token or the application key only the logs_read_data scope.',
      'Name the keys something neutral, like log-poller: org admins can see the names.'
    ]
  },
  newrelic: {
    id: 'newrelic',
    label: 'New Relic',
    description: 'NRQL queries through NerdGraph',
    setupHelp: [
      'Create a User key in New Relic, under your user menu > API keys.',
      'The Account ID is in the account dropdown and on the API keys page.',
      'The user needs access to the account the logs are in.'
    ]
  }
}
