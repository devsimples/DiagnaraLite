import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { buildNrql, checkWhereClause } from '../src/main/sources/newrelic/nrql'

describe('checkWhereClause', () => {
  it('accepts a plain condition, even with reserved words inside quotes', () => {
    expect(checkWhereClause("service.name = 'aaa' AND level = 'ERROR'")).toBeUndefined()
    expect(checkWhereClause("message LIKE '%SELECT failed since restart%'")).toBeUndefined()
  })

  it('rejects SELECT, FROM, SINCE, UNTIL, LIMIT and FACET outside quotes, in any case', () => {
    for (const word of ['SELECT', 'from', 'Since', 'UNTIL', 'limit', 'FACET']) {
      expect(checkWhereClause(`level = 'ERROR' ${word} x`)).toMatch(new RegExp(word.toUpperCase()))
    }
  })

  it('rejects an empty condition', () => {
    expect(checkWhereClause('  ')).toMatch(/required/)
  })
})

describe('buildNrql', () => {
  it('builds the full query with the window in epoch milliseconds, oldest first, at the maximum limit', () => {
    expect(buildNrql({ eventType: 'Log', where: "level = 'ERROR'", from: '2026-11-18T10:00:00.000Z', to: '2026-11-18T10:10:00.000Z' })).toBe(
      "SELECT * FROM Log WHERE (level = 'ERROR') SINCE 1794996000000 UNTIL 1794996600000 ORDER BY timestamp ASC LIMIT MAX"
    )
  })

  it('keeps the window and limit outside the condition for any accepted condition', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z. =']{1,30}$/), (where) => {
        fc.pre(checkWhereClause(where) === undefined)
        const q = buildNrql({ eventType: 'Log', where, from: '2026-11-18T10:00:00.000Z', to: '2026-11-18T10:10:00.000Z' })
        expect(q.endsWith('ORDER BY timestamp ASC LIMIT MAX')).toBe(true)
        expect(q).toContain(`WHERE (${where}) SINCE`)
      })
    )
  })
})
