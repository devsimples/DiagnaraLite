import { useEffect, useState } from 'react'
import { CircleAlert, KeyRound, Loader2, LogIn, Pencil, Plug, Plus, Trash2, X } from 'lucide-react'
import {
  DATADOG_SITES,
  DATADOG_SITE_IDS,
  LOG_SOURCE_STATE_LABELS,
  NEWRELIC_REGION_IDS,
  PROVIDER_INFO,
  isLogSourceDown,
  secretFieldsOf,
  type LogSourceProviderId,
  type LogSourceState,
  type LogSourceTestResult,
  type LogSourceView
} from '@shared/log-sources'
import { relativeTime } from './format'
import { SECRET_LABELS, emptyForm, entryOf, formFromView, formToInput, suggestName, type LogSourceForm } from './log-source-form'

const BUTTON = 'inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-card px-2.5 py-1 text-xs font-medium text-ink-soft shadow-card hover:bg-surface disabled:opacity-40'
const PRIMARY = 'inline-flex shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white shadow-card hover:bg-accent-600 disabled:opacity-40'
const INPUT = 'w-full rounded-md border border-line bg-white px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent-line focus:ring-2 focus:ring-accent-line/40'

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

const STATE_TONE: Record<LogSourceState, string> = {
  connected: 'bg-ok/12 text-[#0d7a4d]',
  checking: 'bg-surface-2 text-muted',
  not_tested: 'bg-surface-2 text-muted',
  missing_keys: 'bg-crit/12 text-[#b3302e]',
  invalid_keys: 'bg-crit/12 text-[#b3302e]',
  missing_permission: 'bg-crit/12 text-[#b3302e]',
  rate_limited: 'bg-warn/15 text-[#9a6a06]',
  unreachable: 'bg-warn/15 text-[#9a6a06]',
  sign_in_needed: 'bg-crit/12 text-[#b3302e]',
  error: 'bg-crit/12 text-[#b3302e]'
}

const PROVIDER_BADGE: Record<LogSourceProviderId, { text: string; tone: string }> = {
  datadog: { text: 'DD', tone: 'bg-[#632ca6] text-white' },
  newrelic: { text: 'NR', tone: 'bg-[#1ce783] text-[#0b2a1d]' }
}

export function ProviderBadge({ provider, small }: { provider: LogSourceProviderId; small?: boolean }) {
  const b = PROVIDER_BADGE[provider]
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center rounded font-semibold ${b.tone} ${small ? 'size-4 text-[8px]' : 'size-7 text-[10px]'}`}>
      {b.text}
    </span>
  )
}

export function StateBadge({ state }: { state: LogSourceState }) {
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${STATE_TONE[state]}`}>{LOG_SOURCE_STATE_LABELS[state]}</span>
}

/** Where a source points, in one line: site or region, and how it signs in. */
function whereOf(view: LogSourceView): string {
  const e = view.entry
  if (e.provider === 'newrelic') return `${PROVIDER_INFO.newrelic.label} · ${e.region} · account ${e.accountId}`
  if (e.auth === 'mcp_oauth') return `${PROVIDER_INFO.datadog.label} · sign-in through the MCP server "${e.mcpServer}"`
  return `${PROVIDER_INFO.datadog.label} · ${e.site} · ${e.auth === 'pat' ? 'personal access token' : 'API and application keys'}`
}

type DialogState = { mode: 'add' } | { mode: 'edit'; view: LogSourceView }

/** Settings > Log sources: where pipelines read logs from, without Claude (spec 002). */
export function LogSourcesSection({ sources }: { sources: LogSourceView[] }) {
  const [dialog, setDialog] = useState<DialogState | null>(null)
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-2xl text-sm text-muted">
          Pipelines read logs from these sources on their own schedule, straight from the provider&apos;s API. Polling never goes through Claude and never uses your
          plan. Keys are stored encrypted on this Mac and are never shown again.
        </p>
        <button className={PRIMARY} onClick={() => setDialog({ mode: 'add' })}>
          <Plus className="size-4" /> Add log source
        </button>
      </div>
      {sources.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line bg-card px-6 py-10 text-center text-sm text-muted">
          No log sources yet. Add Datadog or New Relic to let pipelines read errors.
        </div>
      ) : (
        <ul aria-label="Log sources" className="space-y-2">
          {sources.map((s) => (
            <LogSourceRow key={s.name} view={s} onEdit={() => setDialog({ mode: 'edit', view: s })} />
          ))}
        </ul>
      )}
      {dialog && <LogSourceDialog dialog={dialog} taken={sources.map((s) => s.name)} onClose={() => setDialog(null)} />}
    </div>
  )
}

function LogSourceRow({ view, onEdit }: { view: LogSourceView; onEdit: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mcp = view.entry.provider === 'datadog' && view.entry.auth === 'mcp_oauth'
  const act = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }
  const removeTitle = view.pipelines.length ? `Used by ${view.pipelines.join(', ')}` : 'Remove this log source and its keys'
  return (
    <li className="rounded-lg border border-line bg-card px-4 py-3 shadow-card">
      <div className="flex items-center gap-3">
        <ProviderBadge provider={view.entry.provider} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-mono text-sm font-medium text-ink">{view.name}</span>
            <StateBadge state={view.state} />
            {view.implicit && <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">From pipeline YAML</span>}
          </div>
          <div className="truncate text-xs text-muted">
            {whereOf(view)}
            {view.entry.description ? ` · ${view.entry.description}` : ''}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {mcp ? (
            <button className={BUTTON} disabled={busy !== null} onClick={() => void act('signin', () => window.lite.logSources.signIn(view.name))}>
              {busy === 'signin' ? <Loader2 className="size-3 animate-spin" /> : <LogIn className="size-3" />} Sign in
            </button>
          ) : null}
          <button className={BUTTON} disabled={busy !== null} onClick={() => void act('test', () => window.lite.logSources.test(view.name))}>
            {busy === 'test' ? <Loader2 className="size-3 animate-spin" /> : <Plug className="size-3" />} Test
          </button>
          {!view.implicit && (
            <>
              <button className={BUTTON} disabled={busy !== null} onClick={onEdit} title={mcp ? 'Edit' : 'Edit or replace keys'}>
                {mcp ? <Pencil className="size-3" /> : <KeyRound className="size-3" />} {mcp ? 'Edit' : 'Edit / keys'}
              </button>
              <button
                className={BUTTON}
                disabled={busy !== null || view.pipelines.length > 0}
                title={removeTitle}
                onClick={() => {
                  if (window.confirm(`Remove ${view.name} and its stored keys?`)) void act('remove', () => window.lite.logSources.remove(view.name))
                }}
              >
                <Trash2 className="size-3" /> Remove
              </button>
            </>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 pl-10 text-xs text-muted">
        <span>Last read: {view.lastOkAt ? relativeTime(view.lastOkAt) : 'never'}</span>
        <span>Pipelines: {view.pipelines.length ? view.pipelines.join(', ') : 'none'}</span>
        {Object.keys(view.keyHints).length > 0 && (
          <span>
            Keys:{' '}
            {Object.entries(view.keyHints)
              .map(([field, last4]) => `${SECRET_LABELS[field] ?? field} ••••${last4}`)
              .join(', ')}
          </span>
        )}
      </div>
      {view.detail && isLogSourceDown(view.state) && <div className="mt-1 pl-10 text-xs text-crit">{view.detail}</div>}
      {view.detail && !isLogSourceDown(view.state) && <div className="mt-1 pl-10 text-xs text-faint">{view.detail}</div>}
      {error && <div className="mt-1 pl-10 text-xs text-crit">{error}</div>}
    </li>
  )
}

function LogSourceDialog({ dialog, taken, onClose }: { dialog: DialogState; taken: string[]; onClose: () => void }) {
  const isNew = dialog.mode === 'add'
  const view = dialog.mode === 'edit' ? dialog.view : undefined
  const [form, setForm] = useState<LogSourceForm | null>(view ? formFromView(view) : null)
  const [nameTouched, setNameTouched] = useState(!isNew)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<LogSourceTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const update = (patch: Partial<LogSourceForm>) =>
    setForm((prev) => {
      if (!prev) return prev
      const next = { ...prev, ...patch }
      if (isNew && !nameTouched && !('name' in patch)) next.name = suggestName(next, taken)
      return next
    })
  const choose = (provider: LogSourceProviderId) => {
    const f = emptyForm(provider)
    setForm({ ...f, name: suggestName(f, taken) })
  }

  const input = form ? formToInput(form, { isNew, keyHints: view?.keyHints ?? {} }) : null
  const test = async () => {
    if (!input) return
    setError(null)
    setResult(null)
    // Editing may leave keys empty: the test then uses the stored ones.
    if (!input.ok) return setError(input.error)
    setTesting(true)
    try {
      setResult(await window.lite.logSources.testInput(input.input))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setTesting(false)
    }
  }
  const save = async () => {
    if (!input) return
    if (!input.ok) return setError(input.error)
    setSaving(true)
    setError(null)
    try {
      await window.lite.logSources.save(input.input, isNew)
      onClose()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-20 flex items-center justify-center bg-ink/10" onClick={onClose}>
      <div
        role="dialog"
        aria-label={isNew ? 'Add log source' : `Edit ${view?.name}`}
        className="flex max-h-[88vh] w-[600px] flex-col rounded-lg border border-line bg-card shadow-card"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <div className="font-medium text-ink">{isNew ? (form ? `Add ${PROVIDER_INFO[form.provider].label}` : 'Add log source') : `Edit ${view?.name}`}</div>
            <div className="mt-0.5 text-sm text-muted">{form ? PROVIDER_INFO[form.provider].description : 'Choose where your logs live.'}</div>
          </div>
          <button onClick={onClose} className="rounded p-1 text-muted hover:bg-surface" title="Close">
            <X className="size-4" />
          </button>
        </header>

        {!form ? (
          <div className="grid grid-cols-2 gap-3 p-5">
            {(Object.keys(PROVIDER_INFO) as LogSourceProviderId[]).map((p) => (
              <button
                key={p}
                onClick={() => choose(p)}
                className="flex items-center gap-3 rounded-lg border border-line bg-white px-4 py-4 text-left shadow-card outline-none hover:border-accent-line hover:bg-accent-soft focus-visible:ring-2 focus-visible:ring-accent-line"
              >
                <ProviderBadge provider={p} />
                <div>
                  <div className="font-medium text-ink">{PROVIDER_INFO[p].label}</div>
                  <div className="text-xs text-muted">{PROVIDER_INFO[p].description}</div>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <ul className="list-disc space-y-0.5 rounded-md bg-accent-soft py-2 pl-8 pr-3 text-xs text-ink-soft">
              {(form.provider === 'datadog' && form.auth === 'mcp_oauth'
                ? ['Uses the Datadog MCP server configured in Claude Code, with a sign-in of its own. No keys needed.']
                : PROVIDER_INFO[form.provider].setupHelp
              ).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <Field label="Name" help={isNew ? 'Pipelines refer to it as source.connection. It cannot change later.' : undefined}>
              <input
                className={`${INPUT} font-mono`}
                value={form.name}
                disabled={!isNew}
                onChange={(e) => {
                  setNameTouched(true)
                  update({ name: e.target.value })
                }}
              />
            </Field>
            {form.provider === 'datadog' && (
              <>
                <Field label="Authentication">
                  <div className="space-y-1 text-sm">
                    <label className="flex items-center gap-2">
                      <input type="radio" checked={form.auth === 'pat'} onChange={() => update({ auth: 'pat' })} className="accent-accent" />
                      Personal access token <span className="text-muted">— recommended by Datadog</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="radio" checked={form.auth === 'api_keys'} onChange={() => update({ auth: 'api_keys' })} className="accent-accent" />
                      API and application keys
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="radio" checked={form.auth === 'mcp_oauth'} onChange={() => update({ auth: 'mcp_oauth' })} className="accent-accent" />
                      Sign in through the Datadog MCP server
                    </label>
                  </div>
                </Field>
                {form.auth !== 'mcp_oauth' ? (
                  <Field label="Site">
                    <select className={INPUT} value={form.site} onChange={(e) => update({ site: e.target.value as LogSourceForm['site'] })}>
                      {DATADOG_SITE_IDS.map((s) => (
                        <option key={s} value={s}>
                          {DATADOG_SITES[s].label}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : (
                  <Field label="MCP server name" help="The name of the Datadog MCP server in Claude Code.">
                    <input className={`${INPUT} font-mono`} value={form.mcpServer} onChange={(e) => update({ mcpServer: e.target.value })} />
                  </Field>
                )}
              </>
            )}
            {form.provider === 'newrelic' && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Region">
                  <select className={INPUT} value={form.region} onChange={(e) => update({ region: e.target.value as LogSourceForm['region'] })}>
                    {NEWRELIC_REGION_IDS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Account ID">
                  <input className={`${INPUT} font-mono`} inputMode="numeric" value={form.accountId} onChange={(e) => update({ accountId: e.target.value })} />
                </Field>
              </div>
            )}
            {secretFieldsOf(entryOf(form)).map((field) => (
              <Field
                key={field}
                label={SECRET_LABELS[field] ?? field}
                help={view?.keyHints[field] ? `Stored: ••••${view.keyHints[field]}. Leave empty to keep it.` : undefined}
              >
                <input
                  className={`${INPUT} font-mono`}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={form.secrets[field] ?? ''}
                  placeholder={view?.keyHints[field] ? `••••${view.keyHints[field]}` : ''}
                  onChange={(e) => update({ secrets: { ...form.secrets, [field]: e.target.value } })}
                />
              </Field>
            ))}
            <Field label="Description" help="Optional.">
              <input className={INPUT} value={form.description} onChange={(e) => update({ description: e.target.value })} />
            </Field>
            {result && (
              <div className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm ${result.state === 'connected' ? 'bg-ok/10 text-[#0d7a4d]' : 'bg-crit/10 text-[#b3302e]'}`}>
                {result.state !== 'connected' && <CircleAlert className="mt-0.5 size-4 shrink-0" />}
                <div>
                  <span className="font-medium">{LOG_SOURCE_STATE_LABELS[result.state]}.</span> {result.detail}
                </div>
              </div>
            )}
            {error && <div className="text-sm text-crit">{error}</div>}
          </div>
        )}

        {form && (
          <footer className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
            {isNew ? (
              <button className={BUTTON} onClick={() => setForm(null)}>
                Back
              </button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <button className={BUTTON} disabled={testing || saving} onClick={() => void test()}>
                {testing ? <Loader2 className="size-3 animate-spin" /> : <Plug className="size-3" />} Test connection
              </button>
              <button className={PRIMARY} disabled={testing || saving} onClick={() => void save()}>
                {saving && <Loader2 className="size-3.5 animate-spin" />} Save
              </button>
            </div>
          </footer>
        )}
      </div>
    </div>
  )
}

function Field({ label, help, children }: { label: string; help?: string | undefined; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-ink-soft">{label}</span>
      {children}
      {help && <span className="mt-1 block text-xs text-muted">{help}</span>}
    </label>
  )
}
