export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never'
  const diff = new Date(iso).getTime() - now
  const abs = Math.abs(diff)
  const units: [number, string][] = [
    [86_400_000, 'd'],
    [3_600_000, 'h'],
    [60_000, 'm'],
    [1_000, 's']
  ]
  for (const [ms, unit] of units) {
    if (abs >= ms) {
      const n = Math.floor(abs / ms)
      return diff < 0 ? `${n}${unit} ago` : `in ${n}${unit}`
    }
  }
  return 'now'
}

/** Local date and time to the minute, like `2026-12-09 14:07`. */
export function dateTime(iso: string | null): string {
  if (!iso) return 'never'
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

/** `claude-sonnet-5-5` or `claude-haiku-4-5-20251001` becomes `Sonnet 5.5` or `Haiku 4.5`. Other ids are shown as they are. */
export function modelLabel(id: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id)
  if (!match) return id
  const [, family = '', major, minor] = match
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`
}
