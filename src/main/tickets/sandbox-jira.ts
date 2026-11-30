import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { SandboxIssue } from '@shared/tickets'
import type { Orm } from '../db/client'
import { sandboxComments, sandboxIssues } from '../db/schema'
import { wordSearch } from '../db/text-search'

export interface NewSandboxIssue {
  project: string
  type: string
  summary: string
  description: string
  labels?: string[]
}

type IssueRow = typeof sandboxIssues.$inferSelect

/** Fake Jira kept in the local database, so investigations never create real tickets yet (ADR 0008). */
export class SandboxJira {
  constructor(private readonly orm: Orm) {}

  async create(input: NewSandboxIssue): Promise<SandboxIssue> {
    const project = input.project.trim().toUpperCase()
    const row = await this.orm.transaction(async (tx) => {
      // One writer per project at a time, so numbers do not repeat.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${project}))`)
      const [last] = await tx
        .select({ n: sql<number>`coalesce(max(${sandboxIssues.number}), 0)` })
        .from(sandboxIssues)
        .where(eq(sandboxIssues.project, project))
      const number = (last?.n ?? 0) + 1
      const [inserted] = await tx
        .insert(sandboxIssues)
        .values({ key: `${project}-${number}`, project, number, type: input.type, summary: input.summary, description: input.description, labels: input.labels ?? [] })
        .returning()
      return inserted!
    })
    return toIssue(row, [])
  }

  async get(key: string): Promise<SandboxIssue | undefined> {
    const [row] = await this.orm.select().from(sandboxIssues).where(eq(sandboxIssues.key, key.toUpperCase()))
    if (!row) return undefined
    const comments = await this.orm.select().from(sandboxComments).where(eq(sandboxComments.issueKey, row.key)).orderBy(asc(sandboxComments.createdAt))
    return toIssue(row, comments)
  }

  /** Open issues matching words of the text in the summary or description. Best matches first, then newest. */
  async search(query: { text?: string; project?: string; includeClosed?: boolean }): Promise<SandboxIssue[]> {
    const conditions = []
    const text = query.text ? wordSearch(query.text, [sandboxIssues.summary, sandboxIssues.description]) : undefined
    if (text) conditions.push(text.where)
    if (query.project) conditions.push(eq(sandboxIssues.project, query.project.toUpperCase()))
    if (!query.includeClosed) conditions.push(eq(sandboxIssues.status, 'Open'))
    const rows = await this.orm
      .select()
      .from(sandboxIssues)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(...(text ? [desc(text.score)] : []), desc(sandboxIssues.createdAt))
      .limit(20)
    return rows.map((r) => toIssue(r, []))
  }

  async comment(key: string, body: string): Promise<void> {
    const issue = await this.get(key)
    if (!issue) throw new Error(`issue ${key} does not exist`)
    await this.orm.insert(sandboxComments).values({ issueKey: issue.key, body })
  }
}

function toIssue(row: IssueRow, comments: (typeof sandboxComments.$inferSelect)[]): SandboxIssue {
  return {
    key: row.key,
    project: row.project,
    type: row.type,
    summary: row.summary,
    description: row.description,
    status: row.status,
    labels: row.labels as string[],
    createdAt: row.createdAt.toISOString(),
    comments: comments.map((c) => ({ body: c.body, createdAt: c.createdAt.toISOString() }))
  }
}
