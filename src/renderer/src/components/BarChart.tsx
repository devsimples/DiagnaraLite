import { useState } from 'react'

export interface Bar {
  /** Shown under the bar when `showLabel` is true, and in the tooltip. */
  label: string
  tooltip: string
  value: number
  showLabel?: boolean
}

const HEIGHT = 120
const GAP = 2

/** Single-series vertical bars with a hover tooltip. One hue: the bars show magnitude, not identity. */
export function BarChart({ bars, ariaLabel }: { bars: Bar[]; ariaLabel: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...bars.map((b) => b.value))
  const active = hover === null ? null : bars[hover]

  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <div className="mb-1 text-right text-[10px] text-faint">{max.toLocaleString()}</div>
      <div role="img" aria-label={ariaLabel} className="flex items-end border-b border-line" style={{ height: HEIGHT, gap: GAP }}>
        {bars.map((b, i) => {
          const h = b.value === 0 ? 0 : Math.max(2, (b.value / max) * HEIGHT)
          return (
            // The hit target is the whole column, taller than the bar itself.
            <div key={i} className="flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)}>
              <div
                className={`w-full rounded-t-[4px] transition-colors ${hover === i ? 'bg-accent-700' : 'bg-accent'}`}
                style={{ height: h }}
              />
            </div>
          )
        })}
      </div>
      <div className="mt-1 flex text-[10px] text-faint" style={{ gap: GAP }}>
        {bars.map((b, i) => (
          <div key={i} className="flex-1 overflow-visible whitespace-nowrap text-center">
            {b.showLabel ? b.label : ''}
          </div>
        ))}
      </div>
      {active && hover !== null && (
        <div
          role="tooltip"
          className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-md border border-line bg-card px-2.5 py-1.5 text-xs shadow-card"
          style={{ left: `${((hover + 0.5) / bars.length) * 100}%` }}
        >
          <div className="whitespace-nowrap text-muted">{active.tooltip}</div>
          <div className="font-semibold text-ink">{active.value.toLocaleString()}</div>
        </div>
      )}
    </div>
  )
}

/** Labelled horizontal bars for a short ranked or ordered list. Values are printed, so color is not the only cue. */
export function BarList({ items, emptyText }: { items: { label: string; value: number; hint?: string; muted?: boolean }[]; emptyText: string }) {
  const max = Math.max(1, ...items.map((i) => i.value))
  if (items.every((i) => i.value === 0)) return <div className="py-6 text-center text-xs text-faint">{emptyText}</div>
  return (
    <ul className="space-y-2.5">
      {items.map((item) => (
        <li key={item.label} title={item.hint}>
          <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate text-ink-soft">{item.label}</span>
            <span className="font-semibold tabular-nums text-ink">{item.value.toLocaleString()}</span>
          </div>
          <div className="h-1.5 rounded-full bg-surface-2">
            <div
              className={`h-full rounded-full ${item.muted ? 'bg-line-2' : 'bg-accent'}`}
              style={{ width: `${item.value === 0 ? 0 : Math.max(2, (item.value / max) * 100)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}
