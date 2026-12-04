import { useEffect, useState } from 'react'
import { CheckCircle2, CircleAlert, Loader2, Play, RefreshCw, Volume2, VolumeX } from 'lucide-react'
import type { Preferences } from '@shared/preferences'
import { toolPrefixOf, type McpServerEntry } from '@shared/catalog'
import type { Check, McpServerInfo, SystemStatus } from '@shared/system'
import { McpToolsDialog } from '../components/McpToolsDialog'
import { LogSourcesSection } from '../components/LogSourcesSection'
import { AiProviderSection } from '../components/AiProviderSection'
import { AI_PROVIDER_LABELS } from '@shared/ai-provider'
import { LOG_SOURCE_STATE_LABELS, isLogSourceDown } from '@shared/log-sources'

function CheckRow({ label, check, extra }: { label: string; check: Check; extra?: string }) {
  const Icon = check.state === 'ok' ? CheckCircle2 : check.state === 'error' ? CircleAlert : Loader2
  const tone = check.state === 'ok' ? 'text-ok' : check.state === 'error' ? 'text-crit' : 'text-muted animate-spin'
  return (
    <li className="flex items-start gap-3 rounded-lg border border-line bg-card px-4 py-3 shadow-card">
      <Icon className={`mt-0.5 size-4 shrink-0 ${tone}`} />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-ink">{label}</div>
        <div className="text-sm text-muted">{check.detail}</div>
        {extra && (
          <div title={extra} className="mt-1 truncate font-mono text-[11px] text-faint">
            {extra}
          </div>
        )}
      </div>
    </li>
  )
}

const SERVER_TONE: Record<McpServerInfo['status'], string> = {
  connected: 'text-ok',
  needs_auth: 'text-crit',
  failed: 'text-crit',
  pending_approval: 'text-muted',
  unknown: 'text-muted'
}
const SOURCE_LABEL: Record<McpServerInfo['source'], string> = { 'claude-code': 'Claude Code', 'claude.ai': 'claude.ai', lite: 'Lite' }
/** The Lite's own MCP server, pre-approved in every session. */
const LITE_MCP = 'diagnara-lite'

const SMALL_BUTTON = 'shrink-0 rounded-md border border-line bg-card px-2.5 py-1 text-xs font-medium text-ink-soft shadow-card hover:bg-surface disabled:opacity-40'

/** Runs a catalog change and keeps its error next to the control that caused it. */
function useCatalogAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

/** One MCP server available to Lite: its names with their status, and the tools investigations may use. */
function AvailableServerCard({ entryKey, entry, servers, usedByProfiles }: { entryKey: string; entry: McpServerEntry; servers: McpServerInfo[]; usedByProfiles: string[] }) {
  const [choosing, setChoosing] = useState(false)
  const action = useCatalogAction()
  const infoOf = (name: string) => servers.find((s) => s.toolPrefix === toolPrefixOf(name))
  return (
    <div className="rounded-lg border border-line bg-card px-4 py-3 shadow-card">
      <div className="flex items-baseline gap-2">
        <span className="font-mono font-medium text-ink">{entryKey}</span>
        {entry.description && <span className="text-sm text-muted">{entry.description}</span>}
      </div>
      <ul className="mt-1 space-y-1">
        {entry.names.map((name) => {
          const info = infoOf(name)
          return (
            <li key={name} className="flex items-center gap-2 text-sm">
              <span className={`inline-block size-2 shrink-0 rounded-full bg-current ${info ? SERVER_TONE[info.status] : 'text-crit'}`} />
              <span className="text-ink">{name}</span>
              <span className="min-w-0 flex-1 truncate text-muted" title={info?.statusText}>
                {info?.statusText ?? 'not in Claude Code'}
              </span>
              <button
                disabled={action.busy}
                onClick={() => void action.run(() => window.lite.context.setMcpAvailable({ name, available: false }))}
                className={SMALL_BUTTON}
              >
                Remove
              </button>
            </li>
          )
        })}
      </ul>
      <div className="mt-2 flex items-center gap-2 text-sm">
        <span className="shrink-0 text-muted">Tools:</span>
        {entry.tools ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-soft" title={entry.tools.join('\n')}>
            {entry.tools.length} · {entry.tools.join(', ')}
          </span>
        ) : (
          <span className="flex-1 text-ink">all tools</span>
        )}
        <button onClick={() => setChoosing(true)} className={SMALL_BUTTON}>
          Choose tools
        </button>
      </div>
      {choosing && (
        <McpToolsDialog
          entryKey={entryKey}
          entry={entry}
          onSave={(tools) => action.run(() => window.lite.context.setMcpTools(entryKey, tools))}
          onClose={() => setChoosing(false)}
        />
      )}
      {usedByProfiles.length > 0 && <div className="mt-1 text-[11px] text-faint">Also used by profiles: {usedByProfiles.join(', ')}</div>}
      {action.error && <div className="mt-1 text-sm text-crit">{action.error}</div>}
    </div>
  )
}

/** A server Claude Code has that is not available to Lite yet. */
function AddServerRow({ server, availableKeys }: { server: McpServerInfo; availableKeys: string[] }) {
  const [adding, setAdding] = useState(false)
  const [sameAs, setSameAs] = useState('')
  const action = useCatalogAction()
  return (
    <li data-server={server.name} className="px-4 py-2 text-sm">
      <div className="flex items-center gap-3">
        <span className={`inline-block size-2 shrink-0 rounded-full bg-current ${SERVER_TONE[server.status]}`} title={server.statusText} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium text-ink">{server.name}</span>
            <span className="rounded bg-surface px-1.5 text-[11px] text-faint">{SOURCE_LABEL[server.source]}</span>
          </div>
          <div className="truncate font-mono text-[11px] text-faint">{server.toolPrefix}*</div>
        </div>
        <span className="w-48 shrink-0 truncate text-muted" title={server.statusText}>
          {server.statusText}
        </span>
        {!adding && (
          <button onClick={() => setAdding(true)} className={SMALL_BUTTON}>
            Add to Lite
          </button>
        )}
      </div>
      {adding && (
        <div className="mt-2 flex flex-wrap items-center gap-2 pl-5">
          <span className="text-muted">Add</span>
          <select
            value={sameAs}
            onChange={(e) => setSameAs(e.target.value)}
            aria-label={`Add ${server.name} as`}
            className="min-w-0 max-w-full rounded-md border border-line bg-white px-2 py-1 text-xs text-ink"
          >
            <option value="">as a new MCP</option>
            {availableKeys.map((k) => (
              <option key={k} value={k}>
                as another name of {k}
              </option>
            ))}
          </select>
          <button
            disabled={action.busy}
            onClick={async () => {
              const change = { name: server.name, available: true, ...(sameAs ? { sameAs } : {}) }
              if (await action.run(() => window.lite.context.setMcpAvailable(change))) setAdding(false)
            }}
            className={SMALL_BUTTON}
          >
            Add
          </button>
          <button onClick={() => setAdding(false)} className={SMALL_BUTTON}>
            Cancel
          </button>
        </div>
      )}
      {action.error && <div className="mt-1 pl-5 text-crit">{action.error}</div>}
    </li>
  )
}

/**
 * What Lite may use: the MCP servers available to it, from catalog.yaml, and the ones Claude Code has that can be added.
 * Pipelines pick available servers in `access.mcp`; investigations get nothing else.
 */
function McpServersSection({ status }: { status: SystemStatus }) {
  const { mcpServers, mcpAvailable, profiles } = status
  const availableKeys = Object.keys(mcpAvailable)
  const availablePrefixes = new Set(Object.values(mcpAvailable).flatMap((e) => e.names.map(toolPrefixOf)))
  const others = mcpServers.servers.filter((s) => s.toolPrefix !== toolPrefixOf(LITE_MCP) && !availablePrefixes.has(s.toolPrefix))
  return (
    <div className="space-y-6">
      <div>
        <h2 className="mb-1 text-sm font-medium text-muted">Available to Lite</h2>
        <p className="mb-2 text-sm text-muted">
          Pipelines use these by listing their key in <span className="font-mono">access.mcp</span>. Investigations run unattended and get nothing else. Without a
          tool list, every tool of the server is allowed.
        </p>
        {availableKeys.length === 0 && (
          <div className="rounded-lg border border-line bg-card px-4 py-3 text-sm text-muted shadow-card">Nothing yet. Add servers from the list below.</div>
        )}
        <div className="space-y-2">
          {availableKeys.map((key) => (
            <AvailableServerCard
              key={key}
              entryKey={key}
              entry={mcpAvailable[key]!}
              servers={mcpServers.servers}
              usedByProfiles={profiles.filter((p) => p.server === key).map((p) => p.name)}
            />
          ))}
        </div>
      </div>
      <div>
        <h2 className="mb-1 text-sm font-medium text-muted">In Claude Code, not available to Lite</h2>
        <p className="mb-2 text-sm text-muted">
          Every Claude session loads these, but investigations cannot use them. The Lite&apos;s own <span className="font-mono">{LITE_MCP}</span> server is always
          available.
        </p>
        <div className="overflow-hidden rounded-lg border border-line bg-card shadow-card">
          <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-sm text-muted">
            {mcpServers.state === 'pending' && <Loader2 className="size-3.5 animate-spin" />}
            {mcpServers.state === 'error' && <CircleAlert className="size-3.5 text-crit" />}
            {mcpServers.detail}
          </div>
          <ul className="divide-y divide-line">
            {others.map((s) => (
              <AddServerRow key={s.toolPrefix} server={s} availableKeys={availableKeys} />
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

/** Named sets of tools and skills, defined in catalog.yaml and picked by pipelines in `access.profiles`. */
function AccessProfilesSection({ status }: { status: SystemStatus }) {
  const known = new Set(status.mcpServers.servers.map((s) => s.toolPrefix))
  const listed = status.mcpServers.state === 'ok'
  return (
    <div>
      <h2 className="mb-1 text-sm font-medium text-muted">Access profiles</h2>
      <p className="mb-2 text-sm text-muted">
        Defined in <span className="font-mono">catalog.yaml</span> (Company context). Pipelines pick them in{' '}
        <span className="font-mono">access.profiles</span>; default profiles apply to every investigation.
      </p>
      {status.profiles.length === 0 && (
        <div className="rounded-lg border border-line bg-card px-4 py-3 text-sm text-muted shadow-card">
          No profiles yet. Add <span className="font-mono">mcp_servers</span> and <span className="font-mono">profiles</span> to catalog.yaml, as in catalog.example.yaml.
        </div>
      )}
      <div className="space-y-2">
        {status.profiles.map((p) => {
          const missing = listed ? p.serverNames.filter((n) => !known.has(toolPrefixOf(n))) : []
          const alert = status.mcpAlerts.find((a) => a.server === p.server)
          return (
            <div key={p.name} className="rounded-lg border border-line bg-card px-4 py-3 shadow-card">
              <div className="flex items-center gap-2">
                <span className="font-medium text-ink">{p.name}</span>
                {p.default && <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-accent">default</span>}
                {p.server && <span className="text-sm text-muted">on {p.serverNames.join(', ')}</span>}
              </div>
              {p.description && <div className="text-sm text-muted">{p.description}</div>}
              <div className="mt-1 font-mono text-[11px] text-faint">{p.tools.join(' · ') || 'no tools'}</div>
              {p.skills.length > 0 && <div className="mt-1 text-[11px] text-ink-soft">skills: {p.skills.join(', ')}</div>}
              {alert ? (
                <div className="mt-1 text-sm text-crit">Unavailable: {alert.detail}</div>
              ) : (
                missing.length > 0 && <div className="mt-1 text-sm text-crit">Not in Claude Code: {missing.join(', ')}</div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

/** One switch for every pipeline: a sound when an error Lite has never seen shows up. */
function ErrorSoundSettings() {
  const [prefs, setPrefs] = useState<Preferences['errorSound'] | null>(null)
  /** Null until loaded. Empty on systems without built-in sounds (only macOS has them for now). */
  const [sounds, setSounds] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.lite.preferences.get().then((p) => setPrefs(p.errorSound))
    void window.lite.preferences.sounds().then(setSounds)
  }, [])

  const save = async (patch: Partial<Preferences['errorSound']>) => {
    setError(null)
    try {
      setPrefs((await window.lite.preferences.update({ errorSound: patch })).errorSound)
    } catch (e) {
      setError(errorText(e))
    }
  }

  if (!prefs || !sounds) return null
  if (sounds.length === 0)
    return (
      <div>
        <h2 className="mb-2 text-sm font-medium text-muted">Alerts</h2>
        <div className="rounded-lg border border-line bg-card px-4 py-3 text-sm text-muted shadow-card">
          The sound for new errors uses the system sounds of macOS, so it is not available on this system yet. Notifications still show up.
        </div>
      </div>
    )
  return (
    <div>
      <h2 className="mb-2 text-sm font-medium text-muted">Alerts</h2>
      <div className="space-y-3 rounded-lg border border-line bg-card px-4 py-3 shadow-card">
        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" checked={prefs.enabled} onChange={(e) => void save({ enabled: e.target.checked })} className="mt-1 size-4 shrink-0 accent-accent" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-ink">Play a sound on new errors</span>
            <span className="block text-sm text-muted">
              When any active pipeline finds an error Lite has never seen. Known errors stay quiet, and pipelines keep polling when this is off.
            </span>
          </span>
          {prefs.enabled ? <Volume2 className="mt-0.5 size-4 shrink-0 text-accent" /> : <VolumeX className="mt-0.5 size-4 shrink-0 text-faint" />}
        </label>
        <div className="flex items-center gap-2 pl-7">
          <span className="text-sm text-muted">Sound</span>
          <select
            value={prefs.sound}
            disabled={!prefs.enabled}
            onChange={(e) => void save({ sound: e.target.value })}
            className="rounded-md border border-line bg-white px-2 py-1 text-sm text-ink disabled:opacity-40"
          >
            {(sounds.includes(prefs.sound) ? sounds : [prefs.sound, ...sounds]).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <button
            onClick={async () => {
              setError(null)
              try {
                await window.lite.preferences.testSound(prefs.sound)
              } catch (e) {
                setError(errorText(e))
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-3 py-1 text-sm text-ink-soft shadow-card hover:bg-surface"
          >
            <Play className="size-3.5" /> Test sound
          </button>
        </div>
        {error && <div className="pl-7 text-sm text-crit">{error}</div>}
      </div>
    </div>
  )
}

/** Health of what the Lite depends on, and the local ports it uses. */
function SystemSection({ status, onOpenSources }: { status: SystemStatus; onOpenSources: () => void }) {
  const down = status.logSources.filter((v) => isLogSourceDown(v.state) && v.pipelines.length > 0)
  const usesMcpSignIn = status.logSources.some((v) => v.entry.provider === 'datadog' && v.entry.auth === 'mcp_oauth')
  return (
    <div className="space-y-6">
      <ul aria-label="System checks" className="grid gap-2 sm:grid-cols-2">
        <CheckRow label={`AI provider: ${AI_PROVIDER_LABELS[status.ai.provider]}`} check={status.ai} {...(status.ai.path ? { extra: status.ai.path } : {})} />
        <CheckRow label="Docker" check={status.docker} />
        <CheckRow label="Database" check={status.database} />
        <CheckRow label="Local MCP server" check={status.liteMcp} />
        <CheckRow label="Catalog" check={status.catalog} extra="catalog.yaml maps app and database names used in prompts to local repos and MCP servers." />
      </ul>
      {/* Pipelines read logs without Claude; a source they use being down only shows up here when it happens. */}
      {down.map((v) => (
        <div key={v.name} className="flex items-start gap-3 rounded-lg border border-crit/40 bg-crit/10 px-4 py-3">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-crit" />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-ink">
              Pipelines cannot read logs from <span className="font-mono">{v.name}</span>
            </div>
            <div className="text-sm text-muted">
              {LOG_SOURCE_STATE_LABELS[v.state]}
              {v.detail ? `: ${v.detail}` : ''}
            </div>
          </div>
          <button
            onClick={onOpenSources}
            className="inline-flex shrink-0 items-center gap-1.5 self-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white shadow-card hover:bg-accent-600"
          >
            Open log sources
          </button>
        </div>
      ))}
      <div>
        <h2 className="mb-2 text-sm font-medium text-muted">Ports</h2>
        <table className="w-full text-sm">
          <tbody className="[&_td]:border-b [&_td]:border-line [&_td]:py-1.5">
            <tr>
              <td>Postgres</td>
              <td className="text-right font-mono">{status.ports.postgres}</td>
            </tr>
            <tr>
              <td>UI dev server</td>
              <td className="text-right font-mono">{status.ports.renderer}</td>
            </tr>
            <tr>
              <td>Local MCP server</td>
              <td className="text-right font-mono">{status.ports.liteMcp}</td>
            </tr>
            {usesMcpSignIn && (
              <tr>
                <td>Datadog sign-in callback</td>
                <td className="text-right font-mono">{status.ports.oauthCallback}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="font-mono text-[11px] text-faint">workspace folder: {status.appRoot}</div>
    </div>
  )
}

export type SettingsTab = 'system' | 'ai' | 'sources' | 'mcp' | 'profiles' | 'alerts'

/** True when a profile's server is unavailable or missing from Claude Code. Missing servers are only known once `claude mcp list` has finished. */
const profileNeedsAttention = (status: SystemStatus) => {
  if (status.profiles.some((p) => status.mcpAlerts.some((a) => a.server === p.server))) return true
  if (status.mcpServers.state !== 'ok') return false
  const known = new Set(status.mcpServers.servers.map((s) => s.toolPrefix))
  return status.profiles.some((p) => p.serverNames.some((n) => !known.has(toolPrefixOf(n))))
}

const TABS: { id: SettingsTab; label: string; needsAttention: (s: SystemStatus) => boolean }[] = [
  {
    id: 'system',
    label: 'System',
    needsAttention: (s) => [s.ai, s.docker, s.database, s.liteMcp, s.catalog].some((c) => c.state === 'error')
  },
  { id: 'ai', label: 'AI provider', needsAttention: (s) => s.ai.state === 'error' },
  { id: 'sources', label: 'Log sources', needsAttention: (s) => s.logSources.some((v) => isLogSourceDown(v.state)) },
  {
    id: 'mcp',
    label: 'MCP servers',
    // Only servers available to Lite: one it does not use being down changes nothing for investigations.
    needsAttention: (s) => s.mcpServers.state === 'error' || s.mcpAlerts.length > 0
  },
  { id: 'profiles', label: 'Access profiles', needsAttention: profileNeedsAttention },
  { id: 'alerts', label: 'Alerts', needsAttention: () => false }
]

/** The selected tab lives in App, so it survives switching pages and the alert banner can open the tab of the problem. */
export function SettingsPage({
  status,
  tab: selected,
  onTabChange: setSelected
}: {
  status: SystemStatus | null
  tab: SettingsTab
  onTabChange: (tab: SettingsTab) => void
}) {
  const [busy, setBusy] = useState(false)
  if (!status) return <div className="p-8 text-muted">Loading…</div>
  return (
    <div className="space-y-6 p-8">
      <div>
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await window.lite.system.retry()
              } finally {
                setBusy(false)
              }
            }}
            className="inline-flex items-center gap-2 rounded-md border border-line bg-card px-3 py-1.5 text-sm text-ink-soft shadow-card hover:bg-surface disabled:opacity-40"
          >
            <RefreshCw className={`size-3.5 ${busy ? 'animate-spin' : ''}`} /> Check again
          </button>
        </div>
        <div role="tablist" aria-label="Settings sections" className="mt-3 flex gap-1 border-b border-line">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={selected === t.id}
              onClick={() => setSelected(t.id)}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent-line ${
                selected === t.id ? 'border-accent text-accent-700' : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {t.label}
              {t.needsAttention(status) && <span className="size-1.5 rounded-full bg-crit" title="Needs attention" />}
            </button>
          ))}
        </div>
      </div>
      {selected === 'system' && <SystemSection status={status} onOpenSources={() => setSelected('sources')} />}
      {selected === 'ai' && <AiProviderSection status={status} />}
      {selected === 'sources' && <LogSourcesSection sources={status.logSources} />}
      {selected === 'mcp' && <McpServersSection status={status} />}
      {selected === 'profiles' && <AccessProfilesSection status={status} />}
      {selected === 'alerts' && <ErrorSoundSettings />}
    </div>
  )
}
