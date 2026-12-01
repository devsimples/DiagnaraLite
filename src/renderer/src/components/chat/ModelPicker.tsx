import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Lock } from 'lucide-react'
import { CLAUDE_EFFORTS, type ClaudeEffort } from '@shared/runs'
import { modelLabel } from '../format'
import { choiceLabel, EFFORT_LABELS, MODEL_OPTIONS, type ModelChoice } from './model-choice'

const EFFORT_SHORT: Record<ClaudeEffort, string> = { low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max' }

const pill = 'inline-flex max-w-64 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted transition'

/** Model and effort for a new session: a quiet button in the composer that opens a small menu above it. */
export function ModelPicker({ value, onChange, defaultModel }: { value: ModelChoice; onChange: (next: ModelChoice) => void; defaultModel?: string }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const models = [
    { value: '', label: 'Default', hint: defaultModel ? `${modelLabel(defaultModel)}, from your Claude Code settings` : 'The model set in Claude Code' },
    ...MODEL_OPTIONS.map((o) => ({ ...o, latest: true }))
  ]

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`${pill} hover:bg-surface hover:text-ink ${open ? 'bg-surface text-ink' : ''}`}
      >
        <span className="truncate font-medium text-ink-soft">{choiceLabel(value, defaultModel)}</span>
        <ChevronDown className="size-3 shrink-0" />
      </button>

      {open && (
        <div role="dialog" aria-label="Model and effort" className="absolute right-0 bottom-full z-20 mb-2 w-80 rounded-xl border border-line bg-card p-1.5 shadow-lg">
          <div className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">Model</div>
          {models.map((m) => {
            const selected = m.value === value.model
            return (
              <button
                key={m.value || 'default'}
                type="button"
                onClick={() => onChange({ ...value, model: m.value })}
                className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface ${selected ? 'bg-accent-soft/60' : ''}`}
              >
                <Check className={`mt-0.5 size-3.5 shrink-0 text-accent ${selected ? '' : 'invisible'}`} />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm text-ink">
                    {m.label}
                    {'latest' in m && <span className="rounded bg-surface-2 px-1 text-[10px] text-muted" title="The alias starts the newest version of this model">latest</span>}
                  </span>
                  <span className="block truncate text-xs text-muted">{m.hint}</span>
                </span>
              </button>
            )
          })}

          <div className="mx-2 my-1.5 border-t border-line" />
          <div className="flex items-baseline justify-between px-2 pb-1.5">
            <span className="text-[11px] font-medium tracking-wide text-faint uppercase">Effort</span>
            <span className="text-[11px] text-faint">{value.effort ? EFFORT_LABELS[value.effort] : 'Claude Code default'}</span>
          </div>
          <div className="mx-2 mb-1.5 grid grid-cols-6 rounded-lg bg-surface-2 p-0.5 text-xs" role="radiogroup" aria-label="Effort">
            {(['', ...CLAUDE_EFFORTS] as const).map((e) => {
              const selected = e === value.effort
              return (
                <button
                  key={e || 'default'}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  title={e ? EFFORT_LABELS[e] : 'Use the Claude Code default'}
                  onClick={() => onChange({ ...value, effort: e })}
                  className={`rounded-md px-1 py-1 transition ${selected ? 'bg-card font-medium text-accent-700 shadow-card' : 'text-muted hover:text-ink'}`}
                >
                  {e ? EFFORT_SHORT[e] : 'Auto'}
                </button>
              )
            })}
          </div>
          <p className="px-2 pb-1 text-[11px] leading-snug text-faint">Higher effort thinks longer and uses more of the plan quota.</p>
        </div>
      )}
    </div>
  )
}

/** What a running session uses. Fixed: resuming keeps the flags the session started with. */
export function SessionModelBadge({ model, effort }: { model: string | null; effort: ClaudeEffort | null }) {
  return (
    <span className={pill} title={`${model ?? 'Reported when the session starts'}. Fixed for this session.`}>
      <span className="truncate font-medium text-ink-soft">{model ? modelLabel(model) : 'Model…'}</span>
      {effort && <span className="shrink-0">· {EFFORT_LABELS[effort]}</span>}
      <Lock className="size-3 shrink-0 text-faint" />
    </span>
  )
}
