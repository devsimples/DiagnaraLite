import type { LogEvent, SignatureSummary } from '@shared/signals'

export interface CardChatInput {
  signature: SignatureSummary
  samples: LogEvent[]
  /** Pipeline that found the card, when it still exists. */
  pipelineName: string | null
}

const MAX_SAMPLES = 3
const MAX_MESSAGE = 1500
const MAX_STACK_LINES = 15
const MAX_NAME = 60

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Name of the chat in the Runs list: the verdict title, or the error message. */
export function cardChatName(s: SignatureSummary): string {
  return `chat · ${cut((s.verdict?.title ?? s.normalizedMessage).replace(/\s+/g, ' ').trim(), MAX_NAME)}`
}

/**
 * First message of a chat the engineer opens from a board card: what the card knows, and how to guide them.
 * The chat runs in the app folder, so it already has the company context and the engineer's MCP servers.
 */
export function cardChatPrompt({ signature: s, samples, pipelineName }: CardChatInput): string {
  const lines = [
    "Let's investigate this board card together, step by step.",
    '',
    '## Card',
    '',
    ...(s.verdict ? [`- Title: ${s.verdict.title}`] : []),
    `- Kind: ${s.kind === 'finding' ? 'review finding' : 'log error'}`,
    `- Service: ${s.service ?? 'unknown'}`,
    `- Environment: ${s.env ?? 'unknown'}`,
    ...(s.errorKind ? [`- Error kind: ${s.errorKind}`] : []),
    `- Message: ${s.normalizedMessage}`,
    `- Board status: ${s.status}`,
    `- Occurrences: ${s.occurrences}`,
    `- Card created: ${s.createdAt}`,
    `- First seen: ${s.firstSeen}`,
    `- Last seen: ${s.lastSeen}`,
    ...(pipelineName ? [`- Pipeline: ${pipelineName}`] : []),
    ...(s.jiraKey ? [`- Linked ticket: ${s.jiraKey}`] : []),
    `- Card id: ${s.id}`
  ]

  const v = s.verdict
  if (v) {
    lines.push(
      '',
      '## Last investigation',
      '',
      `- Verdict: ${v.verdict}, severity ${v.severity}, confidence ${Math.round(v.confidence * 100)}%`,
      `- Summary: ${v.summary}`,
      `- Root cause hypothesis: ${v.rootCauseHypothesis}`,
      ...(v.suggestedFix ? [`- Suggested fix: ${v.suggestedFix}`] : []),
      ...(v.evidence.length ? ['- Evidence:', ...v.evidence.map((e) => `  - ${e.kind}: ${e.description}${e.link ? ` (${e.link})` : ''}`)] : [])
    )
  }

  const shown = samples.slice(0, MAX_SAMPLES)
  if (shown.length) {
    lines.push('', `## Sample events (${shown.length} of ${samples.length})`)
    for (const e of shown) {
      const head = [e.ts, e.logger, e.traceId ? `trace ${e.traceId}` : null].filter(Boolean).join(' · ')
      const stack = e.stack.slice(0, MAX_STACK_LINES)
      lines.push('', head, '```', cut(e.errorMessage, MAX_MESSAGE), ...(stack.length ? ['', ...stack] : []), '```')
    }
  }

  lines.push(
    '',
    '## How to guide me',
    '',
    '- Start with a short summary of what is already known and what is still open.',
    '- Propose the next two or three checks, cheapest first, and ask me which one to run.',
    '- Run one check at a time, show what you found with links or file paths, and wait for me before going further.',
    '- Use the company context and the MCP servers available here. Say when something needs access you do not have.',
    '- Report only: no tickets, comments, commits or merge requests unless I ask.'
  )
  return lines.join('\n')
}
