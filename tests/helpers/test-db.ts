import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import pg from 'pg'
import { openDatabase, type LiteDatabase } from '../../src/main/db/client'
import { migrateDatabase } from '../../src/main/db/migrate'

const HOST_URL = process.env.LITE_TEST_PG_URL ?? 'postgres://lite:lite@127.0.0.1:55437'

async function admin<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: `${HOST_URL}/diagnara_lite` })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

/** A brand-new database per test file, built from the real migrations and dropped on close. Needs `npm run db:up`. */
export async function freshTestDatabase(): Promise<LiteDatabase> {
  const name = `lite_test_${randomBytes(4).toString('hex')}`
  await admin((c) => c.query(`CREATE DATABASE ${name}`))
  const db = openDatabase(`${HOST_URL}/${name}`)
  await migrateDatabase(db, resolve(__dirname, '../../drizzle'))
  return {
    ...db,
    close: async () => {
      await db.close()
      await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`))
    }
  }
}
