import { useCallback, useEffect, useState } from 'react'
import { BookText, ClipboardCheck, KanbanSquare, MessageSquarePlus, MessagesSquare, Settings, Workflow, type LucideIcon } from 'lucide-react'
import { API_VERSION } from '@shared/ipc'
import type { SystemStatus } from '@shared/system'
import { LOG_SOURCE_STATE_LABELS, isLogSourceDown } from '@shared/log-sources'
import { BoardPage } from './pages/BoardPage'
import { DashboardPage } from './pages/DashboardPage'
import { ContextPage } from './pages/ContextPage'
import { PipelinesPage } from './pages/PipelinesPage'
import { ReviewsPage } from './pages/ReviewsPage'
import { RunsPage } from './pages/RunsPage'
import { SettingsPage, type SettingsTab } from './pages/SettingsPage'
import { subscribeRuns, useRuns } from './store/runs'
import { isNewChatShortcut } from './components/shortcuts'
import logo from '../../../resources/logo.png'

type Page = 'dashboard' | 'board' | 'pipelines' | 'reviews' | 'runs' | 'context' | 'settings'

export function App() {
  const [page, setPage] = useState<Page>('board')
  const [status, setStatus] = useState<SystemStatus | null>(null)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('system')

  useEffect(() => {
    void window.lite.system.status().then(setStatus)
    const off = window.lite.system.onChanged(setStatus)
    const offRuns = subscribeRuns()
    const offFocus = window.lite.runs.onFocus(() => setPage('runs'))
    return () => {
      off()
      offRuns()
      offFocus()
    }
  }, [])

  useEffect(() => {
    if (status?.ready) void useRuns.getState().loadRuns()
  }, [status?.ready])

  const openNewChat = useCallback(() => {
    useRuns.getState().select(null)
    setPage('runs')
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isNewChatShortcut(e)) return
      e.preventDefault()
      openNewChat()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openNewChat])

  const ready = status?.ready ?? false
  // Only sources pipelines use: an unused one being down changes nothing.
  const downSources = status ? status.logSources.filter((v) => isLogSourceDown(v.state) && v.pipelines.length > 0) : []
  const problem =
    status &&
    ([status.ai, status.docker, status.database, status.liteMcp].some((c) => c.state === 'error') || status.mcpAlerts.length > 0 || downSources.length > 0)
  // Only once the environment is up: while it starts, Settings already shows each step.
  const unavailable = status?.ready
    ? [
        ...downSources.map((v) => `Pipelines cannot read logs from ${v.name}: ${(v.detail ?? LOG_SOURCE_STATE_LABELS[v.state]).replace(/\.$/, '')}.`),
        ...status.mcpAlerts.map((a) => `MCP server ${a.server} is unavailable (${a.detail}). Investigations of pipelines that use it will fail.`)
      ]
    : []

  return (
    <div className="flex h-full bg-paper text-ink">
      <nav aria-label="Main" className="flex w-[76px] shrink-0 flex-col items-center gap-1 border-r border-line bg-card py-4">
        <button
          onClick={() => setPage('dashboard')}
          aria-label="Overview"
          aria-current={page === 'dashboard' ? 'page' : undefined}
          title="Overview"
          className={`mb-3 rounded-lg p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent-line ${page === 'dashboard' ? 'bg-accent-soft' : 'hover:bg-surface'}`}
        >
          <img src={logo} alt="" className="size-8" draggable={false} />
        </button>
        <NavButton item={NEW_CHAT_ITEM} active={false} onClick={openNewChat} accent />
        <div className="my-2 h-px w-10 bg-line" />
        {NAV_ITEMS.map((item) => (
          <NavButton
            key={item.page}
            item={{ ...item, id: item.page }}
            active={page === item.page}
            onClick={() => setPage(item.page)}
            alert={item.page === 'settings' && !!problem}
          />
        ))}
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">
        {unavailable.length > 0 && (
          <div role="alert" className="flex items-start gap-3 border-b border-crit/40 bg-crit/10 px-4 py-2 text-sm text-[#b3302e]">
            <ul className="min-w-0 flex-1 space-y-0.5">
              {unavailable.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {page !== 'settings' && (
              <button
                onClick={() => {
                  // Log sources first: without them pipelines read nothing. MCP alerts only affect investigations.
                  setSettingsTab(downSources.length ? 'sources' : status?.mcpAlerts.length ? 'mcp' : 'system')
                  setPage('settings')
                }}
                className="shrink-0 rounded-md border border-crit/40 bg-card px-2.5 py-1 text-xs font-medium hover:bg-surface">
                Open Settings
              </button>
            )}
          </div>
        )}
        {window.lite.apiVersion !== API_VERSION && (
          <div className="border-b border-warn/40 bg-warn/10 px-4 py-2 text-sm text-[#9a6a06]">
            The app was updated while open. Quit and start it again to use the new features. Running sessions can be resumed afterwards.
          </div>
        )}
        <div className="min-h-0 flex-1">
        {page === 'dashboard' && (
          <DashboardPage
            ready={ready}
            onNavigate={setPage}
            onOpenRun={(id) => {
              useRuns.getState().select(id)
              setPage('runs')
            }}
          />
        )}
        {page === 'board' && (
          <BoardPage
            ready={ready}
            onOpenRun={(id) => {
              useRuns.getState().select(id)
              setPage('runs')
            }}
          />
        )}
        {page === 'pipelines' && (
          <PipelinesPage
            ready={ready}
            logSources={status?.logSources ?? []}
            onOpenSources={() => {
              setSettingsTab('sources')
              setPage('settings')
            }}
          />
        )}
        {page === 'reviews' && (
          <ReviewsPage
            ready={ready}
            onOpenRun={(id) => {
              useRuns.getState().select(id)
              setPage('runs')
            }}
          />
        )}
        {page === 'runs' && status && (
          <RunsPage
            ready={ready}
            ai={status.ai}
            onOpenAiSettings={() => {
              setSettingsTab('ai')
              setPage('settings')
            }}
          />
        )}
        {page === 'settings' && <SettingsPage status={status} tab={settingsTab} onTabChange={setSettingsTab} />}
        {/* Kept mounted so an unsaved draft survives switching pages. */}
        <div className={page === 'context' ? 'h-full' : 'hidden'}>
          <ContextPage active={page === 'context'} />
        </div>
        </div>
      </main>
    </div>
  )
}

type NavItem = { page: Page; label: string; name: string; description: string; icon: LucideIcon }
type NavButtonItem = Omit<NavItem, 'page'> & { id: string }

const NEW_CHAT_KEYS = navigator.userAgent.includes('Mac') ? '⌘N' : 'Ctrl+N'

const NEW_CHAT_ITEM: NavButtonItem = {
  id: 'new-chat', label: 'New chat', name: 'New chat', icon: MessageSquarePlus,
  description: `Start a conversation with Claude from any page. Shortcut: ${NEW_CHAT_KEYS}.`
}

const NAV_ITEMS: NavItem[] = [
  { page: 'board', label: 'Board', name: 'Error board', icon: KanbanSquare,
    description: 'New errors your pipelines found, grouped by signature. Start an investigation from a card.' },
  { page: 'pipelines', label: 'Pipelines', name: 'Pipelines', icon: Workflow,
    description: 'Jobs that watch a Datadog query on a schedule and send each new error to the board, or review a dashboard every week.' },
  { page: 'reviews', label: 'Reviews', name: 'Reviews', icon: ClipboardCheck,
    description: 'Scheduled reviews of a dashboard: what changed since the last one, proven findings and ticket drafts.' },
  { page: 'runs', label: 'Runs', name: 'Runs', icon: MessagesSquare,
    description: 'Chat with Claude and follow every investigation session, live or finished.' },
  { page: 'context', label: 'Context', name: 'Company context', icon: BookText,
    description: 'CONTEXT.md and catalog.yaml: apps, Datadog services, queries, known noise and local repos. Every new session reads them.' },
  { page: 'settings', label: 'Settings', name: 'Settings', icon: Settings,
    description: 'Health of Claude Code, Docker, the database and the Datadog login.' }
]

function NavButton(props: { item: NavButtonItem; active: boolean; onClick: () => void; alert?: boolean; accent?: boolean }) {
  const { item } = props
  const Icon = item.icon
  const tipId = `nav-tip-${item.id}`
  const look = props.accent
    ? 'bg-accent text-white shadow-card hover:bg-accent-600'
    : props.active
      ? 'bg-accent-soft text-accent-700'
      : 'text-muted hover:bg-surface hover:text-ink'
  return (
    <button
      onClick={props.onClick}
      aria-label={item.name}
      aria-describedby={tipId}
      aria-current={props.active ? 'page' : undefined}
      className={`group relative flex w-16 flex-col items-center gap-1 rounded-md px-1 py-2 outline-none focus-visible:ring-2 focus-visible:ring-accent-line ${look}`}
    >
      <Icon className="size-5" />
      <span className="text-[11px] font-medium leading-none">{item.label}</span>
      {props.alert && <span className="absolute right-3 top-1.5 size-2 rounded-full bg-crit" />}
      <span
        id={tipId}
        role="tooltip"
        className="pointer-events-none invisible absolute left-full top-1/2 z-50 ml-2 w-60 -translate-y-1/2 rounded-md border border-line bg-card px-3 py-2 text-left opacity-0 shadow-card transition-opacity group-hover:visible group-hover:opacity-100 group-hover:delay-300 group-focus-visible:visible group-focus-visible:opacity-100"
      >
        <span className="block text-sm font-medium text-ink">{item.name}</span>
        <span className="mt-0.5 block text-xs leading-snug text-muted">{item.description}</span>
        {props.alert && <span className="mt-1 block text-xs font-medium text-crit">A check is failing. Open Settings to see which.</span>}
      </span>
    </button>
  )
}
