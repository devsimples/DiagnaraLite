import { or, sql, type AnyColumn, type SQL } from 'drizzle-orm'

const MAX_WORDS = 12

/** Words of 3+ letters or digits, lowercased, without repeats. */
export function searchWords(text: string): string[] {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3)
  return [...new Set(words)].slice(0, MAX_WORDS)
}

const pattern = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/**
 * Text search like a tracker's: a row matches when any word appears in any column, and rows with more
 * matching words rank first. Claude writes queries as loose words, not exact phrases.
 */
export function wordSearch(text: string, columns: AnyColumn[]): { where: SQL | undefined; score: SQL<number> } | undefined {
  const words = searchWords(text)
  if (words.length === 0) return undefined
  const hit = (word: string) => or(...columns.map((c) => sql`${c} ilike ${pattern(word)}`))!
  return {
    where: or(...words.map(hit)),
    score: sql<number>`(${sql.join(
      words.map((w) => sql`(case when ${hit(w)} then 1 else 0 end)`),
      sql` + `
    )})`
  }
}
