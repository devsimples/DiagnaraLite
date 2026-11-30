/** What the chat view renders. Derived from stored stream-json events, so it works for live and past runs. */
export type ChatItem =
  | { kind: 'assistant_text'; text: string }
  | { kind: 'user_text'; text: string }
  | { kind: 'tool_use'; id: string; name: string; input: unknown; subagent: boolean }
  | { kind: 'tool_result'; toolUseId: string; text: string; isError: boolean }
  | { kind: 'result'; ok: boolean; text?: string; costUsd?: number; numTurns?: number }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

function flattenText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(isObj)
    .map((part) => (part.type === 'text' ? (str(part.text) ?? '') : ''))
    .join('')
}

export function chatItemsFromEvent(event: unknown): ChatItem[] {
  if (!isObj(event)) return []
  const message = isObj(event.message) ? event.message : undefined

  if (event.type === 'assistant' && message && Array.isArray(message.content)) {
    const subagent = event.parent_tool_use_id !== null && event.parent_tool_use_id !== undefined
    return message.content.filter(isObj).flatMap((block): ChatItem[] => {
      if (block.type === 'text' && str(block.text)) return [{ kind: 'assistant_text', text: block.text as string }]
      if (block.type === 'tool_use') return [{ kind: 'tool_use', id: str(block.id) ?? '', name: str(block.name) ?? '', input: block.input, subagent }]
      return []
    })
  }

  if (event.type === 'user' && message) {
    if (typeof message.content === 'string') return message.content ? [{ kind: 'user_text', text: message.content }] : []
    if (!Array.isArray(message.content)) return []
    return message.content.filter(isObj).flatMap((block): ChatItem[] => {
      if (block.type === 'tool_result') {
        return [{ kind: 'tool_result', toolUseId: str(block.tool_use_id) ?? '', text: flattenText(block.content), isError: block.is_error === true }]
      }
      if (block.type === 'text' && str(block.text)) return [{ kind: 'user_text', text: block.text as string }]
      return []
    })
  }

  if (event.type === 'result') {
    const item: ChatItem = { kind: 'result', ok: event.is_error !== true && event.subtype === 'success' }
    const text = str(event.result)
    if (text !== undefined) item.text = text
    if (typeof event.total_cost_usd === 'number') item.costUsd = event.total_cost_usd
    if (typeof event.num_turns === 'number') item.numTurns = event.num_turns
    return [item]
  }

  return []
}
