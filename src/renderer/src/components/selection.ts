/**
 * The selection after a click on `id` in a list shown in `order`. A plain click toggles the run;
 * with `range` (shift), every run between the anchor (the last plain click) and `id` is selected.
 */
export function nextSelection(selected: ReadonlySet<string>, order: readonly string[], id: string, anchor: string | null, range: boolean): Set<string> {
  const next = new Set(selected)
  const from = anchor ? order.indexOf(anchor) : -1
  const to = order.indexOf(id)
  if (range && from >= 0 && to >= 0) {
    for (const each of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(each)
    return next
  }
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}
