import { useEffect, useMemo, useState } from 'react'
import { CircleAlert, Loader2, RefreshCw, Search, X } from 'lucide-react'
import type { McpServerEntry } from '@shared/catalog'
import type { McpToolsListing } from '@shared/system'
import { toolChoices } from './mcp-tool-choices'

const BUTTON = 'shrink-0 rounded-md border border-line bg-card px-2.5 py-1 text-xs font-medium text-ink-soft shadow-card hover:bg-surface disabled:opacity-40'
const PRIMARY = 'shrink-0 rounded-md bg-accent px-3 py-1 text-xs font-medium text-white shadow-card hover:bg-accent-600 disabled:opacity-40'

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

/**
 * Picks the tools investigations may use from an MCP available to Lite. The list comes from a Claude session,
 * so it shows exactly the tools sessions get. Saving with "All tools" removes the list from catalog.yaml.
 */
export function McpToolsDialog({
  entryKey,
  entry,
  onSave,
  onClose
}: {
  entryKey: string
  entry: McpServerEntry
  onSave: (tools: string[]) => Promise<boolean>
  onClose: () => void
}) {
  const [listing, setListing] = useState<McpToolsListing | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [onlySelected, setOnlySelected] = useState(Boolean(entry.tools?.length))
  const [selected, setSelected] = useState(() => new Set(entry.tools ?? []))
  const [filter, setFilter] = useState('')
  const [saving, setSaving] = useState(false)

  const load = (refresh: boolean) => {
    setLoading(true)
    setLoadError(null)
    window.lite.system
      .mcpTools(refresh)
      .then(setListing)
      .catch((e: unknown) => setLoadError(errorText(e)))
      .finally(() => setLoading(false))
  }
  useEffect(() => load(false), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { tools, unlisted } = useMemo(() => toolChoices(entry.names, listing?.servers ?? [], entry.tools), [entry, listing])
  const needle = filter.trim().toLowerCase()
  const visible = needle ? tools.filter((t) => t.name.toLowerCase().includes(needle)) : tools

  const toggle = (name: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  const selectMany = (names: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      for (const n of names) {
        if (on) next.add(n)
        else next.delete(n)
      }
      return next
    })

  const save = async () => {
    setSaving(true)
    const ok = await onSave(onlySelected ? tools.map((t) => t.name).filter((n) => selected.has(n)) : [])
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <div className="fixed inset-0 z-20 flex items-center justify-center bg-ink/10" onClick={onClose}>
      <div
        role="dialog"
        aria-label={`Tools of ${entryKey}`}
        className="flex max-h-[85vh] w-[640px] flex-col rounded-lg border border-line bg-card shadow-card"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <div className="font-medium text-ink">
              Tools of <span className="font-mono">{entryKey}</span>
            </div>
            <div className="mt-0.5 text-sm text-muted">What investigations of pipelines that use this MCP may call.</div>
          </div>
          <button onClick={onClose} className="rounded p-1 text-muted hover:bg-surface" title="Close">
            <X className="size-4" />
          </button>
        </header>

        <div className="space-y-1.5 border-b border-line px-5 py-3 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" name="mode" checked={!onlySelected} onChange={() => setOnlySelected(false)} className="accent-accent" />
            <span className="text-ink">All tools</span>
            <span className="text-muted">— including ones the server adds later</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="mode" checked={onlySelected} onChange={() => setOnlySelected(true)} className="accent-accent" />
            <span className="text-ink">Only the selected tools</span>
          </label>
        </div>

        <div className={`flex min-h-0 flex-1 flex-col ${onlySelected ? '' : 'pointer-events-none opacity-40'}`}>
          <div className="flex items-center gap-2 border-b border-line px-5 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line bg-white px-2 py-1">
              <Search className="size-3.5 shrink-0 text-faint" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={`Filter ${tools.length} tools`}
                aria-label="Filter tools"
                className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-ink outline-none"
              />
            </div>
            <button className={BUTTON} disabled={!visible.length} onClick={() => selectMany(visible.filter((t) => t.readOnly).map((t) => t.name), true)}>
              Read-only
            </button>
            <button className={BUTTON} disabled={!visible.length} onClick={() => selectMany(visible.map((t) => t.name), true)}>
              All{needle ? ' shown' : ''}
            </button>
            <button className={BUTTON} disabled={!visible.length} onClick={() => selectMany(visible.map((t) => t.name), false)}>
              None{needle ? ' shown' : ''}
            </button>
          </div>

          {unlisted.length > 0 && !loading && (
            <div className="flex items-start gap-2 border-b border-line bg-surface px-5 py-2 text-xs text-muted">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" />
              <div>
                No tools from {unlisted.map((u) => `${u.name} (${u.reason})`).join(', ')}. Connect it in Claude Code and refresh the list.
              </div>
            </div>
          )}

          <ul className="min-h-[120px] flex-1 divide-y divide-line overflow-y-auto">
            {loading && (
              <li className="flex items-center gap-2 px-5 py-4 text-sm text-muted">
                <Loader2 className="size-4 animate-spin" /> Asking Claude Code for the tools. Takes a few seconds, uses no quota.
              </li>
            )}
            {!loading && loadError && (
              <li className="flex items-start gap-2 px-5 py-4 text-sm text-crit">
                <CircleAlert className="mt-0.5 size-4 shrink-0" /> {loadError}
              </li>
            )}
            {!loading && !loadError && visible.length === 0 && <li className="px-5 py-4 text-sm text-muted">{tools.length ? 'No tool matches the filter.' : 'No tools listed.'}</li>}
            {!loading &&
              visible.map((t) => (
                <li key={t.name}>
                  <label className="flex cursor-pointer items-center gap-2.5 px-5 py-1.5 hover:bg-surface">
                    <input type="checkbox" aria-label={t.name} checked={selected.has(t.name)} onChange={() => toggle(t.name)} className="size-4 shrink-0 accent-accent" />
                    <span className={`min-w-0 flex-1 truncate font-mono text-[12px] ${t.offered ? 'text-ink' : 'text-faint line-through'}`}>{t.name}</span>
                    {t.readOnly && <span className="rounded bg-surface-2 px-1.5 py-px text-[10px] text-muted">read-only</span>}
                    {t.destructive && <span className="rounded bg-crit/10 px-1.5 py-px text-[10px] text-crit">destructive</span>}
                    {!t.offered && <span className="text-[10px] text-faint">not offered now</span>}
                  </label>
                </li>
              ))}
          </ul>
        </div>

        <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
          <button className={BUTTON} disabled={loading} onClick={() => load(true)} title="Ask Claude Code again">
            <RefreshCw className={`inline size-3 ${loading ? 'animate-spin' : ''}`} /> Refresh list
          </button>
          <span className="min-w-0 flex-1 truncate text-xs text-muted">
            {onlySelected ? `${tools.filter((t) => selected.has(t.name)).length} of ${tools.length} selected` : 'Every tool allowed'}
          </span>
          <button className={BUTTON} onClick={onClose}>
            Cancel
          </button>
          <button className={PRIMARY} disabled={saving || (onlySelected && !tools.some((t) => selected.has(t.name)))} onClick={() => void save()}>
            Save
          </button>
        </footer>
      </div>
    </div>
  )
}
