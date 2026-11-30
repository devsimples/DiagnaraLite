/** Structured result of an investigation (spec section 7), in the shape the app uses. */
export interface Verdict {
  verdict: 'bug' | 'not_a_bug' | 'duplicate' | 'inconclusive'
  duplicateOfSignatureId: string | null
  severity: 'critical' | 'high' | 'medium' | 'low'
  title: string
  summary: string
  rootCauseHypothesis: string
  confidence: number
  evidence: { kind: 'log' | 'trace' | 'code' | 'query' | 'metric'; description: string; link: string | null }[]
  suggestedFix: string | null
  ticketBodyMarkdown: string
  ticket: { action: 'created' | 'commented' | 'none'; key: string | null }
}
