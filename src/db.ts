import { readdir, readFile } from 'node:fs/promises'
import postgres from 'postgres'

export type Sql = postgres.Sql

export const connect = (url: string): Sql => postgres(url, { max: 10, onnotice: () => {} })

const dir = new URL('../migrations/', import.meta.url)

/** Runs the migrations that this database has not had yet, all or nothing. */
export async function migrate(sql: Sql): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
  return await sql.begin(async (tx) => {
    // Two copies starting together must not both migrate.
    await tx`SELECT pg_advisory_xact_lock(7340001)`
    await tx`CREATE TABLE IF NOT EXISTS migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`
    const done = new Set((await tx<{ name: string }[]>`SELECT name FROM migrations`).map((r) => r.name))
    const unknown = [...done].filter((name) => !files.includes(name))
    if (unknown.length) {
      throw new Error(`The database is from a newer Phurmur version (${unknown.join(', ')}). Upgrade Phurmur, or restore a backup.`)
    }
    const todo = files.filter((f) => !done.has(f))
    for (const file of todo) {
      await tx.unsafe(await readFile(new URL(file, dir), 'utf8'))
      await tx`INSERT INTO migrations (name) VALUES (${file})`
    }
    return todo
  })
}
