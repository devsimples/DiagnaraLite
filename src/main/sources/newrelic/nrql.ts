import type { NewRelicEventType } from '@shared/log-sources'

/** Clauses the poll owns: the window, the limit and the shape of the rows (spec 002, D4). */
const RESERVED = /\b(SELECT|FROM|SINCE|UNTIL|LIMIT|FACET)\b/i

/** Removes 'quoted values' and `quoted attribute names`, so words inside them are not taken for clauses. */
const withoutQuoted = (text: string) => text.replace(/'(?:[^']|'')*'/g, "''").replace(/`[^`]*`/g, '``')

/** Checks the `WHERE` condition a New Relic pipeline writes. Returns the problem, or undefined when it is fine. */
export function checkWhereClause(where: string): string | undefined {
  if (!where.trim()) return 'the NRQL condition is required, like: service.name = \'aaa\' AND level = \'ERROR\''
  const word = RESERVED.exec(withoutQuoted(where))?.[1]
  if (word) return `write only the WHERE condition, without ${word.toUpperCase()}: Lite adds the window and the limit`
  return undefined
}

export const NRQL_LIMIT = 5000

/** The full query of one poll window: every attribute, oldest first, at the maximum limit. */
export function buildNrql(q: { eventType: NewRelicEventType; where: string; from: string; to: string }): string {
  return `SELECT * FROM ${q.eventType} WHERE (${q.where}) SINCE ${Date.parse(q.from)} UNTIL ${Date.parse(q.to)} ORDER BY timestamp ASC LIMIT MAX`
}
