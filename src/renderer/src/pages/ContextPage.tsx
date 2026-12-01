import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, RotateCcw, Save } from 'lucide-react'
import type { ContextFile, ContextFileId, ContextProblem } from '@shared/context'
import { CodeEditor, type EditorLanguage } from '../components/editor/CodeEditor'
import { problemMarkers } from '../components/editor/yaml-ranges'

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : String(e))

interface FileInfo {
  id: ContextFileId
  name: string
  example: string
  language: string
  editorLanguage: EditorLanguage
  description: string
}

const FILES: FileInfo[] = [
  {
    id: 'context',
    name: 'CONTEXT.md',
    example: 'CONTEXT.example.md',
    language: 'Markdown',
    editorLanguage: 'markdown',
    description:
      'Applications, Datadog services, queries, known noise and tools. Every new session reads it: the chat through CLAUDE.md and investigations in their system prompt. Sessions already open keep the version they started with.'
  },
  {
    id: 'catalog',
    name: 'catalog.yaml',
    example: 'catalog.example.yaml',
    language: 'YAML',
    editorLanguage: 'yaml',
    description:
      'Maps the app and database names that pipelines use in workspace and access.repos to local repos, Datadog services and MCP servers. Pipelines and investigations read it every time they start, so a save takes effect right away.'
  }
]

/**
 * Editor of the company context files. Stays mounted while hidden, and keeps one editor per file,
 * so a draft survives switching pages and tabs.
 */
export function ContextPage({ active }: { active: boolean }) {
  const [selected, setSelected] = useState<ContextFileId>('context')
  const [dirty, setDirty] = useState<Partial<Record<ContextFileId, boolean>>>({})
  const onDirty = useCallback((id: ContextFileId, value: boolean) => setDirty((d) => (d[id] === value ? d : { ...d, [id]: value })), [])

  return (
    <div className="flex h-full flex-col gap-4 p-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Company context</h1>
        <div role="tablist" aria-label="Context files" className="mt-3 flex gap-1 border-b border-line">
          {FILES.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={selected === f.id}
              onClick={() => setSelected(f.id)}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-1.5 font-mono text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-accent-line ${
                selected === f.id ? 'border-accent text-accent-700' : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {f.name}
              {dirty[f.id] && <span className="size-1.5 rounded-full bg-accent" title="Unsaved changes" />}
            </button>
          ))}
        </div>
      </div>
      {FILES.map((f) => (
        <div key={f.id} className={selected === f.id ? 'flex min-h-0 flex-1 flex-col gap-4' : 'hidden'}>
          <FileEditor file={f} active={active && selected === f.id} onDirty={onDirty} />
        </div>
      ))}
    </div>
  )
}

/**
 * Editor of one file. Claude sessions may edit the file too, so it reloads the file when shown and refuses to save over a newer version.
 * Files with rules (catalog.yaml) are validated while typing, and an invalid file is never saved.
 */
function FileEditor({ file, active, onDirty }: { file: FileInfo; active: boolean; onDirty: (id: ContextFileId, dirty: boolean) => void }) {
  const [loaded, setLoaded] = useState<ContextFile | null>(null)
  const [draft, setDraft] = useState('')
  /** Newer version found on disk while the engineer had unsaved edits. */
  const [onDisk, setOnDisk] = useState<ContextFile | null>(null)
  const [problems, setProblems] = useState<ContextProblem[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const dirty = loaded !== null && draft !== loaded.content
  const markers = useMemo(
    // Only YAML problems carry a path that points into the text.
    () => (file.editorLanguage === 'yaml' ? problemMarkers(draft, problems) : []),
    [file.editorLanguage, draft, problems]
  )
  // Listeners read the latest editor state through this ref instead of a stale closure.
  const latest = useRef({ loaded, dirty })
  latest.current = { loaded, dirty }

  useEffect(() => onDirty(file.id, dirty), [file.id, dirty, onDirty])

  const take = useCallback((c: ContextFile) => {
    setLoaded(c)
    setDraft(c.content)
    setOnDisk(null)
    setError(null)
  }, [])

  /** Picks up edits made outside the app. Unsaved edits are never replaced; a banner offers to reload instead. */
  const refresh = useCallback(async () => {
    try {
      const c = await window.lite.context.get(file.id)
      const { loaded: current, dirty: editing } = latest.current
      if (!current || !editing) take(c)
      else setOnDisk(c.version !== current.version ? c : null)
    } catch (e) {
      setError(cleanError(e))
    }
  }, [file.id, take])

  useEffect(() => {
    if (!active) return
    void refresh()
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [active, refresh])

  useEffect(() => {
    if (!loaded) return
    let stale = false
    const timer = setTimeout(() => {
      window.lite.context
        .validate(file.id, draft)
        .then((p) => !stale && setProblems(p))
        .catch(() => undefined)
    }, 250)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [file.id, draft, loaded])

  const save = useCallback(async () => {
    if (!loaded || !dirty || busy) return
    setBusy(true)
    setError(null)
    try {
      take(await window.lite.context.save(file.id, draft, loaded.version))
      setSavedAt(new Date())
    } catch (e) {
      setError(cleanError(e))
      const c = await window.lite.context.get(file.id).catch(() => null)
      if (c && c.version !== loaded.version) setOnDisk(c)
    } finally {
      setBusy(false)
    }
  }, [file.id, loaded, dirty, busy, draft, take])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, save])

  if (!loaded) return <div className="text-muted">{error ?? 'Loading…'}</div>

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted">{file.description}</p>
          <div className="mt-1 truncate font-mono text-[11px] text-faint" title={loaded.path}>
            {loaded.path}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <ToolbarButton disabled={!dirty || busy} onClick={() => take(loaded)} title="Discard unsaved changes">
            <RotateCcw className="size-3.5" /> Discard
          </ToolbarButton>
          <ToolbarButton
            primary
            disabled={!dirty || busy || problems.length > 0}
            onClick={() => void save()}
            title={problems.length ? 'Fix the problems below before saving' : 'Save (⌘S)'}
          >
            <Save className="size-3.5" /> {busy ? 'Saving…' : loaded.exists ? 'Save' : `Create ${file.name}`}
          </ToolbarButton>
        </div>
      </div>

      {!loaded.exists && (
        <div className="rounded-md border border-accent-line bg-accent-soft px-3 py-2 text-sm text-ink-soft">
          {file.name} does not exist yet. This is the example from {file.example}; saving creates the file.
        </div>
      )}
      {onDisk && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-[#9a6a06]">
          <span>{file.name} changed on disk, probably by a Claude session. Reload to see it; your unsaved edits will be discarded.</span>
          <ToolbarButton onClick={() => take(onDisk)}>
            <RefreshCw className="size-3.5" /> Reload
          </ToolbarButton>
        </div>
      )}
      {error && !onDisk && <div className="rounded-md border border-crit/40 bg-crit/8 px-3 py-2 text-sm text-[#b3302e]">{error}</div>}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-white shadow-card focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft">
        <CodeEditor fill label={file.name} language={file.editorLanguage} value={draft} onChange={setDraft} problems={markers} />
        {problems.length > 0 && (
          <ul aria-label="Problems" className="max-h-28 overflow-auto border-t border-crit/30 bg-crit/8 px-4 py-2 font-mono text-[11.5px] text-[#b3302e]">
            {problems.map((p, i) => (
              <li key={i}>
                {p.path}: {p.message}
              </li>
            ))}
          </ul>
        )}
        <div className="border-t border-line bg-surface px-4 py-2 text-xs text-muted">
          {dirty ? 'Unsaved changes' : savedAt ? `Saved at ${savedAt.toLocaleTimeString()}` : 'No changes'} · {draft.split('\n').length} lines · {file.language}
        </div>
      </div>
    </>
  )
}

function ToolbarButton(props: { primary?: boolean; disabled?: boolean; onClick: () => void; title?: string; children: React.ReactNode }) {
  return (
    <button
      disabled={props.disabled}
      onClick={props.onClick}
      title={props.title}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium shadow-card disabled:opacity-40 ${
        props.primary ? 'bg-accent text-white hover:bg-accent-600' : 'border border-line bg-card text-ink-soft hover:bg-surface'
      }`}
    >
      {props.children}
    </button>
  )
}
