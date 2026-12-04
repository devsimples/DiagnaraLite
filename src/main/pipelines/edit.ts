import { isSeq, parseDocument } from 'yaml'

/**
 * Adds a tool rule to `access.tools`, keeping the rest of the YAML as the engineer wrote it.
 * Used by "Allow and resume" (spec D6, step 4).
 */
export function addAllowedTool(yaml: string, tool: string): string {
  const doc = parseDocument(yaml)
  const current = doc.getIn(['access', 'tools'])
  if (isSeq(current)) {
    if ((current.toJSON() as unknown[]).includes(tool)) return yaml
    current.add(doc.createNode(tool))
  } else {
    doc.setIn(['access', 'tools'], doc.createNode([tool]))
  }
  return doc.toString()
}

/** Replaces the top-level `name`, keeping the rest of the YAML as the engineer wrote it. */
export function setPipelineName(yaml: string, name: string): string {
  const doc = parseDocument(yaml)
  doc.set('name', name)
  return doc.toString()
}
