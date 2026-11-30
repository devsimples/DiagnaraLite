import {
  LOG_SOURCE_NAME,
  secretFieldsOf,
  type DatadogAuth,
  type DatadogSite,
  type LogSourceEntry,
  type LogSourceInput,
  type LogSourceProviderId,
  type LogSourceView,
  type NewRelicRegion
} from '@shared/log-sources'

/** What the Add and Edit log source forms hold. Keys typed here are sent once and never come back. */
export interface LogSourceForm {
  provider: LogSourceProviderId
  name: string
  description: string
  site: DatadogSite
  auth: DatadogAuth
  mcpServer: string
  region: NewRelicRegion
  accountId: string
  secrets: Record<string, string>
}

export const SECRET_LABELS: Record<string, string> = { api_key: 'API key', app_key: 'Application key', pat: 'Personal access token', user_key: 'User API key' }

export const emptyForm = (provider: LogSourceProviderId): LogSourceForm => ({
  provider,
  name: '',
  description: '',
  site: 'US1',
  auth: 'api_keys',
  mcpServer: 'datadog',
  region: 'US',
  accountId: '',
  secrets: {}
})

export function formFromView(view: LogSourceView): LogSourceForm {
  const e = view.entry
  const base = { ...emptyForm(e.provider), name: view.name, description: e.description ?? '' }
  if (e.provider === 'newrelic') return { ...base, region: e.region, accountId: String(e.accountId) }
  if (e.auth === 'mcp_oauth') return { ...base, auth: 'mcp_oauth', mcpServer: e.mcpServer }
  return { ...base, auth: e.auth, site: e.site }
}

/** `datadog-eu1`, `newrelic-us-2`: provider plus site or region, unique among the names given. */
export function suggestName(form: LogSourceForm, taken: string[]): string {
  const where = form.provider === 'newrelic' ? form.region : form.auth === 'mcp_oauth' ? 'mcp' : form.site
  const base = `${form.provider}-${where.toLowerCase()}`
  if (!taken.includes(base)) return base
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`
}

export function entryOf(form: LogSourceForm): LogSourceEntry {
  const description = form.description.trim() ? { description: form.description.trim() } : {}
  if (form.provider === 'newrelic') return { provider: 'newrelic', region: form.region, accountId: Number(form.accountId), ...description }
  if (form.auth === 'mcp_oauth') return { provider: 'datadog', auth: 'mcp_oauth', mcpServer: form.mcpServer.trim() || 'datadog', ...description }
  if (form.auth === 'pat') return { provider: 'datadog', auth: 'pat', site: form.site, ...description }
  return { provider: 'datadog', auth: 'api_keys', site: form.site, ...description }
}

/**
 * The input to save or test, or what is missing. A new source needs every key; an edit keeps the stored ones
 * unless the engineer types a new value.
 */
export function formToInput(form: LogSourceForm, ctx: { isNew: boolean; keyHints: Record<string, string> }): { ok: true; input: LogSourceInput } | { ok: false; error: string } {
  const name = form.name.trim()
  if (!LOG_SOURCE_NAME.test(name)) return { ok: false, error: 'Use lowercase letters, numbers and dashes for the name.' }
  if (form.provider === 'newrelic' && !/^\d+$/.test(form.accountId.trim())) return { ok: false, error: 'The Account ID is a number.' }
  const entry = entryOf({ ...form, accountId: form.accountId.trim() })
  const secrets: Record<string, string> = {}
  for (const field of secretFieldsOf(entry)) {
    const value = form.secrets[field]?.trim()
    if (value) secrets[field] = value
    else if (ctx.isNew || !ctx.keyHints[field]) return { ok: false, error: `Enter the ${SECRET_LABELS[field] ?? field}.` }
  }
  return { ok: true, input: { name, entry, secrets } }
}
