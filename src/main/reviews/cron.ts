/**
 * Five-field cron expressions (minute, hour, day of month, month, day of week) in the machine's time zone,
 * for review schedules (ADR 0011). Supports `*`, numbers, ranges, lists, steps and English day and month names.
 * As in Vixie cron, when both day fields are restricted a day matches if either one does.
 */
export interface CronSchedule {
  readonly source: string
  matches(date: Date): boolean
  /** The latest scheduled minute at or before `date`, within the last year. */
  previous(date: Date): Date | undefined
  /** The first scheduled minute strictly after `date`, within the next year. */
  next(date: Date): Date | undefined
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

interface FieldSpec {
  name: string
  min: number
  max: number
  names?: string[]
  /** Value of the first name: 1 for months, 0 for days. */
  namesFrom?: number
}

const FIELDS: FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS, namesFrom: 1 },
  // 7 is Sunday too.
  { name: 'day of week', min: 0, max: 7, names: DAYS, namesFrom: 0 }
]

const SEARCH_DAYS = 366

export class CronError extends Error {}

interface Field {
  values: Set<number>
  any: boolean
}

function value(token: string, spec: FieldSpec): number {
  const named = spec.names?.indexOf(token.toUpperCase()) ?? -1
  if (named >= 0) return named + (spec.namesFrom ?? 0)
  if (!/^\d+$/.test(token)) throw new CronError(`${spec.name}: '${token}' is not a number${spec.names ? ' or a name' : ''}`)
  const n = Number(token)
  if (n < spec.min || n > spec.max) throw new CronError(`${spec.name}: ${n} is outside ${spec.min}-${spec.max}`)
  return n
}

function parseField(text: string, spec: FieldSpec): Field {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    const pieces = part.split('/')
    const [range, stepText] = pieces
    if (!range || pieces.length > 2) throw new CronError(`${spec.name}: '${part}' is not valid`)
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1) throw new CronError(`${spec.name}: step '${stepText}' must be a positive number`)
    let from: number
    let to: number
    if (range === '*') {
      from = spec.min
      to = spec.name === 'day of week' ? 6 : spec.max
    } else if (range.includes('-')) {
      const [a, b] = range.split('-')
      from = value(a ?? '', spec)
      to = value(b ?? '', spec)
      if (from > to) throw new CronError(`${spec.name}: range '${range}' goes backwards`)
    } else {
      from = value(range, spec)
      to = stepText === undefined ? from : spec.max
    }
    for (let v = from; v <= to; v += step) values.add(spec.name === 'day of week' && v === 7 ? 0 : v)
  }
  return { values, any: text === '*' }
}

export function parseCron(source: string): CronSchedule {
  const parts = source.trim().split(/\s+/)
  if (parts.length !== 5) throw new CronError('use five fields: minute hour day-of-month month day-of-week, like "0 8 * * MON"')
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i] as FieldSpec)) as [Field, Field, Field, Field, Field]
  const minutes = [...minute.values].sort((a, b) => a - b)
  const hours = [...hour.values].sort((a, b) => a - b)

  const dayMatches = (d: Date): boolean => {
    if (!month.values.has(d.getMonth() + 1)) return false
    const byDom = dom.values.has(d.getDate())
    const byDow = dow.values.has(d.getDay())
    if (dom.any && dow.any) return true
    if (dom.any) return byDow
    if (dow.any) return byDom
    return byDom || byDow
  }

  /** The minute on that day, or undefined when a DST jump skips it. */
  const at = (day: Date, h: number, m: number): Date | undefined => {
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0)
    return d.getHours() === h ? d : undefined
  }

  return {
    source,
    matches: (d) => dayMatches(d) && hour.values.has(d.getHours()) && minute.values.has(d.getMinutes()),
    previous(date) {
      for (let i = 0; i <= SEARCH_DAYS; i++) {
        const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() - i)
        if (!dayMatches(day)) continue
        for (const h of [...hours].reverse()) {
          for (const m of [...minutes].reverse()) {
            const candidate = at(day, h, m)
            if (candidate && candidate.getTime() <= date.getTime()) return candidate
          }
        }
      }
      return undefined
    },
    next(date) {
      for (let i = 0; i <= SEARCH_DAYS; i++) {
        const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() + i)
        if (!dayMatches(day)) continue
        for (const h of hours) {
          for (const m of minutes) {
            const candidate = at(day, h, m)
            if (candidate && candidate.getTime() > date.getTime()) return candidate
          }
        }
      }
      return undefined
    }
  }
}

/** Why a schedule is invalid, or undefined when it parses. */
export function cronProblem(source: string): string | undefined {
  try {
    parseCron(source)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
