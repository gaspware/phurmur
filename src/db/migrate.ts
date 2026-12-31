import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Sql } from './client.ts'

/**
 * Runs the .sql files in dir that this schema has not had yet, all or nothing.
 * The forum uses the public schema and each extension has its own.
 */
export async function migrate(sql: Sql, dir: string, schema = 'public'): Promise<string[]> {
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.sql')).sort()
  if (!files.length) return []
  return await sql.begin(async (tx) => {
    // Two copies starting together must not both migrate.
    await tx`SELECT pg_advisory_xact_lock(7340001)`
    if (schema !== 'public') await tx`CREATE SCHEMA IF NOT EXISTS ${tx(schema)}`
    await tx`SELECT set_config('search_path', ${schema === 'public' ? 'public' : `${schema}, public`}, true)`
    const table = tx(`${schema}._migrations`)
    await tx`CREATE TABLE IF NOT EXISTS ${table} (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`
    const done = new Set((await tx<{ name: string }[]>`SELECT name FROM ${table}`).map((r) => r.name))
    const unknown = [...done].filter((name) => !files.includes(name))
    if (unknown.length) {
      throw new Error(`The database was used by a newer version (${unknown.join(', ')}). Install that version, or restore a backup.`)
    }
    const todo = files.filter((f) => !done.has(f))
    for (const file of todo) {
      await tx.unsafe(await readFile(join(dir, file), 'utf8'))
      await tx`INSERT INTO ${table} (name) VALUES (${file})`
    }
    return todo
  })
}
