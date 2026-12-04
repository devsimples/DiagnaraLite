import type { Verdict } from '@shared/verdict'
import { Markdown } from './Markdown'

const SEVERITY: Record<Verdict['severity'], string> = {
  critical: 'bg-crit/15 text-[#b3302e]',
  high: 'bg-crit/10 text-[#b3302e]',
  medium: 'bg-warn/15 text-[#9a6a06]',
  low: 'bg-surface-2 text-muted'
}

const LABEL: Record<Verdict['verdict'], string> = {
  bug: 'Bug',
  not_a_bug: 'Not a bug',
  duplicate: 'Duplicate',
  inconclusive: 'Inconclusive'
}

export function SeverityBadge({ severity }: { severity: Verdict['severity'] }) {
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${SEVERITY[severity]}`}>{severity}</span>
}

export function VerdictLabel({ verdict }: { verdict: Verdict['verdict'] }) {
  return <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent-700">{LABEL[verdict]}</span>
}

/** The structured result of an investigation, shown in the run chat and the signature drawer. */
export function VerdictCard({ verdict: v }: { verdict: Verdict }) {
  return (
    <div className="rounded-lg border border-accent-line bg-card p-4 shadow-card">
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <VerdictLabel verdict={v.verdict} />
        <SeverityBadge severity={v.severity} />
        <span className="text-[11px] text-muted">confidence {Math.round(v.confidence * 100)}%</span>
        {v.ticket.key && <span className="ml-auto rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-ink-soft">{v.ticket.key}</span>}
      </div>
      <div className="font-semibold text-ink">{v.title}</div>
      <Section label="Summary" text={v.summary} />
      <Section label="Probable cause" text={v.rootCauseHypothesis} />
      {v.suggestedFix && <Section label="Suggested fix" text={v.suggestedFix} />}
      {v.evidence.length > 0 && (
        <div className="mt-3">
          <div className="text-xs font-medium text-muted">Evidence</div>
          <ul className="mt-1 space-y-1 text-sm text-ink-soft">
            {v.evidence.map((e, i) => (
              <li key={i}>
                <span className="mr-1.5 rounded bg-surface-2 px-1 text-[10px] uppercase text-muted">{e.kind}</span>
                {e.link ? (
                  <a href={e.link} target="_blank" rel="noreferrer" className="text-accent-700 underline-offset-2 hover:underline">
                    {e.description}
                  </a>
                ) : (
                  e.description
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function Section({ label, text }: { label: string; text: string }) {
  return (
    <div className="mt-3">
      <div className="text-xs font-medium text-muted">{label}</div>
      <Markdown text={text} className="text-sm text-ink-soft" />
    </div>
  )
}
