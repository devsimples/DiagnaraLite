/** Tools whose successful result gets a review card under it (story 004). */
const REVIEWED_TOOLS = new Set(['mcp__diagnara-lite__pipeline_create', 'mcp__diagnara-lite__pipeline_update'])

/** The id of the pipeline a finished pipeline_create or pipeline_update saved, or undefined when no card should show. */
export function reviewedPipelineId(toolName: string, result: { text: string; isError: boolean } | undefined): string | undefined {
  if (!REVIEWED_TOOLS.has(toolName) || !result || result.isError) return undefined
  try {
    const id = (JSON.parse(result.text) as { id?: unknown }).id
    return typeof id === 'string' && id ? id : undefined
  } catch {
    return undefined
  }
}
