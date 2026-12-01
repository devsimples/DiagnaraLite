export interface SessionPromptInput {
  /** prompts/lite-session.md */
  rules: string
  /** CONTEXT.md, when the engineer created it. */
  companyContext?: string
  /** Sessions in the app folder read CLAUDE.md, which already imports the context. */
  insideAppRoot: boolean
}

/** Text appended to the system prompt of every Lite session. */
export function sessionPrompt(input: SessionPromptInput): string {
  if (input.insideAppRoot || !input.companyContext?.trim()) return input.rules
  return `${input.rules.trimEnd()}\n\n# Company context\n\n${input.companyContext.trim()}\n`
}
