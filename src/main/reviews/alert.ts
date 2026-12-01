import type { ReviewSummary } from '@shared/reviews'

/** One notification per finished review. A review the pre-check skipped stays quiet (ADR 0011). */
export function reviewAlert(r: ReviewSummary): { title: string; body: string } | undefined {
  const name = r.pipelineName ?? 'review'
  if (r.status === 'failed') return { title: `Review failed: ${name}`, body: r.error ?? 'See the Reviews page.' }
  if (r.status !== 'done' || !r.result) return undefined
  const total = r.result.findings.length
  const proven = r.result.findings.filter((f) => f.status === 'proven').length
  const first = r.result.verdict.split(/(?<=[.!?])\s/)[0] ?? ''
  return { title: `Review finished: ${name}`, body: `${total} finding${total === 1 ? '' : 's'}, ${proven} proven. ${first}`.trim() }
}
