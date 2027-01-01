import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Db, Sql } from './client.ts'

export const filesIn = async (dir: string) => (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.sql')).sort()

/**
 * Runs the .sql files in dir that this schema has not had yet, all or nothing.
 * The forum uses the public schema and each extension has its own.
 */
export async function migrate(sql: Sql, dir: string, schema = 'public'): Promise<string[]> {
  return (await filesIn(dir)).length ? await sql.begin((tx) => migrateIn(tx, dir, schema)) : []
}

/** The same inside a transaction. With only, it runs just those files, and all of them must be there. */
export async function migrateIn(tx: Db, dir: string, schema: string, only?: string[]): Promise<string[]> {
  const files = await filesIn(dir)
  // Two copies starting together must not both migrate.
  await tx`SELECT pg_advisory_xact_lock(7340001)`
  if (schema !== 'public') await tx`CREATE SCHEMA IF NOT EXISTS ${tx(schema)}`
  await tx`SELECT set_config('search_path', ${schema === 'public' ? 'public' : `${schema}, public`}, true)`
  const table = tx(`${schema}._migrations`)
  await tx`CREATE TABLE IF NOT EXISTS ${table} (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`
  const done = new Set(only ?? (await tx<{ name: string }[]>`SELECT name FROM ${table}`).map((r) => r.name))
  const unknown = [...done].filter((name) => !files.includes(name))
  if (unknown.length) {
    throw new Error(`The database was used by a newer version (${unknown.join(', ')}). Install that version, or restore a backup.`)
  }
  const todo = files.filter((f) => (only ? done.has(f) : !done.has(f)))
  for (const file of todo) {
    await tx.unsafe(await readFile(join(dir, file), 'utf8'))
    await tx`INSERT INTO ${table} (name) VALUES (${file})`
  }
  return todo
}

/** Whether starting would change a database that holds something. */
export async function needsUpdate(sql: Sql, dir: string): Promise<boolean> {
  const [row] = await sql<{ there: boolean }[]>`SELECT to_regclass('public._migrations') IS NOT NULL AS there`
  if (!row!.there) return false
  const done = (await sql<{ name: string }[]>`SELECT name FROM public._migrations`).map((r) => r.name)
  return done.length > 0 && (await filesIn(dir)).some((f) => !done.includes(f))
}
