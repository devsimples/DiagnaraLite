import { isMap, isNode, isScalar, isSeq, parseDocument, type Node } from 'yaml'

export interface TextRange {
  from: number
  to: number
}

const firstLine = (text: string): TextRange => ({ from: 0, to: text.includes('\n') ? text.indexOf('\n') : text.length })

const rangeOf =(node: unknown): TextRange | null => (isNode(node) && node.range ? { from: node.range[0], to: node.range[1] } : null)

/**
 * Where in the YAML text a validation problem lies. `path` is the dotted path the validators report, like `apps.orders-service.repo`.
 * A missing field points at the key of its closest parent that exists, so "repo is required" marks the app that lacks it.
 */
export function rangeOfPath(text: string, path: string): TextRange | null {
  if (path === '(root)') return firstLine(text)
  const doc = parseDocument(text)
  if (path === '(yaml)') {
    const [error] = doc.errors
    return error ? { from: error.pos[0], to: error.pos[1] } : null
  }
  let node: unknown = doc.contents
  let closest: TextRange = firstLine(text)
  for (const segment of path.split('.')) {
    let next: unknown
    if (isMap(node)) {
      const pair = node.items.find((p) => isScalar(p.key) && String(p.key.value) === segment)
      if (pair) closest = rangeOf(pair.key) ?? closest
      next = pair?.value
    } else if (isSeq(node)) {
      next = node.items[Number(segment)]
      closest = rangeOf(next) ?? closest
    }
    if (!isNode(next)) return closest
    node = next as Node
  }
  return rangeOf(node) ?? closest
}

/** Marks each validation problem of a YAML text on its line, for the editor. */
export function problemMarkers(text: string, problems: { path: string; message: string }[]): (TextRange & { message: string })[] {
  return problems.flatMap((p) => {
    const range = rangeOfPath(text, p.path)
    return range ? [{ ...range, message: `${p.path}: ${p.message}` }] : []
  })
}
