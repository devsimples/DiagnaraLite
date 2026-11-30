import { migrate } from 'drizzle-orm/node-postgres/migrator'
import type { LiteDatabase } from './client'

export async function migrateDatabase(db: LiteDatabase, migrationsFolder: string): Promise<void> {
  await migrate(db.orm, { migrationsFolder })
}
