import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema'

export type Orm = NodePgDatabase<typeof schema>

export interface LiteDatabase {
  orm: Orm
  pool: pg.Pool
  close(): Promise<void>
}

export function openDatabase(url: string): LiteDatabase {
  const pool = new pg.Pool({ connectionString: url, max: 5 })
  const orm = drizzle(pool, { schema })
  return { orm, pool, close: () => pool.end() }
}

/** Resolves once the database answers a trivial query, or throws after the timeout. */
export async function waitForDatabase(db: LiteDatabase, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      await db.pool.query('select 1')
      return
    } catch (error) {
      lastError = error
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  throw new Error(`database not reachable: ${String(lastError)}`)
}
