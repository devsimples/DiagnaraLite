import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/main/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.LITE_DATABASE_URL ?? 'postgres://lite:lite@127.0.0.1:55437/diagnara_lite'
  }
})
