import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LiteDatabase } from '../src/main/db/client'
import { SandboxJira } from '../src/main/tickets/sandbox-jira'
import { freshTestDatabase } from './helpers/test-db'

let db: LiteDatabase
let jira: SandboxJira

beforeAll(async () => {
  db = await freshTestDatabase()
  jira = new SandboxJira(db.orm)
})
afterAll(async () => db.close())

describe('SandboxJira', () => {
  it('numbers issues per project like Jira', async () => {
    const a = await jira.create({ project: 'CHK', type: 'Bug', summary: 'Null cart on submit', description: 'NullPointerException in CheckoutController' })
    const b = await jira.create({ project: 'CHK', type: 'Bug', summary: 'Second', description: 'x' })
    const c = await jira.create({ project: 'pay', type: 'Task', summary: 'Other project', description: 'y' })
    expect([a.key, b.key, c.key]).toEqual(['CHK-1', 'CHK-2', 'PAY-1'])
    expect(a).toMatchObject({ project: 'CHK', type: 'Bug', status: 'Open', summary: 'Null cart on submit', comments: [] })
  })

  it('finds open issues by words in the summary or description', async () => {
    const found = await jira.search({ text: 'cart', project: 'CHK' })
    expect(found.map((i) => i.key)).toEqual(['CHK-1'])
    expect(await jira.search({ text: 'nothing like this' })).toEqual([])
  })

  it('matches words anywhere in the text, best matches first, like a Jira text search', async () => {
    const found = await jira.search({ text: 'NullPointerException cart null checkout' })
    expect(found[0]?.key).toBe('CHK-1')
  })

  it('adds comments and returns them with the issue', async () => {
    await jira.comment('CHK-1', 'Seen again after the deploy')
    expect((await jira.get('CHK-1'))?.comments.map((c) => c.body)).toEqual(['Seen again after the deploy'])
    await expect(jira.comment('CHK-404', 'x')).rejects.toThrow(/CHK-404 does not exist/)
  })
})
