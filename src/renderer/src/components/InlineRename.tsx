import { useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'

/**
 * A title that turns into a text field on click. Enter or leaving the field saves, Escape cancels.
 * `onRename` gets the trimmed name, only when it changed; a rejection is reported through `onError`.
 */
export function InlineRename(props: {
  value: string
  onRename: (name: string) => Promise<unknown>
  onError: (message: string) => void
  /** Why renaming is off right now, shown on hover. Undefined means it is allowed. */
  disabledReason?: string
  /** Resets the field when it points at another item. */
  itemKey: string
  className?: string
}) {
  const { value, onRename, onError, disabledReason, itemKey, className = 'font-semibold' } = props
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  useEffect(() => setEditing(false), [itemKey])

  const save = async () => {
    setEditing(false)
    const name = draft.trim()
    if (!name || name === value) return
    try {
      await onRename(name)
    } catch (e) {
      onError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }

  if (editing)
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') setEditing(false)
        }}
        aria-label="Name"
        className={`w-full rounded-md border border-accent bg-paper px-1.5 py-0.5 outline-none ${className}`}
      />
    )
  return (
    <button
      disabled={!!disabledReason}
      onClick={() => {
        setDraft(value)
        setEditing(true)
      }}
      title={disabledReason ?? 'Click to rename'}
      className="group -mx-1.5 flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left enabled:hover:bg-surface disabled:cursor-default"
    >
      <span className={`truncate ${className}`}>{value}</span>
      {!disabledReason && <Pencil className="size-3 shrink-0 text-muted opacity-0 group-hover:opacity-100" />}
    </button>
  )
}
