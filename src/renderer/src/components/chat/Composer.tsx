import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { ArrowUp, Square } from 'lucide-react'

const MAX_HEIGHT_PX = 240

/**
 * One rounded box: the text on top and a toolbar below, with the model button and a round send button on the right.
 * Enter sends, Shift+Enter breaks the line. While Claude works and the box is empty, the round button stops the turn.
 */
export function Composer(props: {
  value: string
  onChange: (text: string) => void
  onSend: () => void
  placeholder: string
  canSend: boolean
  /** Shown on the send button when it is disabled. */
  blockedReason?: string
  onStop?: () => void
  autoFocus?: boolean
  minRows?: number
  left?: ReactNode
  right?: ReactNode
}) {
  const area = useRef<HTMLTextAreaElement>(null)
  const stops = props.onStop !== undefined && !props.value.trim()

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`
  }, [props.value])

  return (
    <div className="rounded-2xl border border-line bg-white shadow-card transition focus-within:border-accent-line focus-within:ring-4 focus-within:ring-accent-soft">
      <textarea
        ref={area}
        value={props.value}
        autoFocus={props.autoFocus}
        rows={props.minRows ?? 2}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (props.canSend) props.onSend()
          }
        }}
        placeholder={props.placeholder}
        className="block w-full resize-none bg-transparent px-4 pt-3 pb-1 leading-relaxed outline-none placeholder:text-faint"
      />
      <div className="flex items-center gap-1 px-2 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-1">{props.left}</div>
        {props.right}
        {stops ? (
          <button
            type="button"
            onClick={props.onStop}
            title="Stop the current turn. The session stays resumable."
            aria-label="Stop"
            className="ml-1 grid size-8 place-items-center rounded-full bg-surface-2 text-ink-soft hover:bg-line"
          >
            <Square className="size-3 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.onSend}
            disabled={!props.canSend}
            title={props.canSend ? 'Send (Enter)' : props.blockedReason}
            aria-label="Send"
            className="ml-1 grid size-8 place-items-center rounded-full bg-accent text-white shadow-card transition hover:bg-accent-600 disabled:bg-surface-2 disabled:text-faint disabled:shadow-none"
          >
            <ArrowUp className="size-4" />
          </button>
        )}
      </div>
    </div>
  )
}
