import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Db, Sql } from '../db/client.ts'
import { filesIn, migrateIn } from '../db/migrate.ts'
import { saveFile } from './tar.ts'

export type Table = { name: string; columns: string[]; file: string }
export type Schema = { name: string; migrations: string[]; tables: Table[]; sequences: { name: string; value: string }[] }

/** People sign in again after a restore, and links from old emails stop working. */
const EMPTY = ['sessions', 'tokens']
const ours = (db: Db) => db`(n.nspname = 'public' OR starts_with(n.nspname, 'ext_'))`

/**
 * Writes every table to a file in folder. All are from the same moment, also while people go on writing.
 * PostgreSQL's own COPY format, so no extra program is needed and the version of the server doesn't matter.
 */
export const dump = (sql: Sql, folder: string): Promise<Schema[]> => sql.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx) => {
  await tx`SET LOCAL datestyle = 'ISO'`
  const tables = await tx<{ schema: string; name: string; columns: string[] }[]>`
    SELECT n.nspname AS schema, c.relname AS name,
      ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped AND attgenerated = '' ORDER BY attnum) AS columns
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND ${ours(tx)} ORDER BY 1, 2`
  const sequences = await tx<{ schema: string; name: string; value: string }[]>`
    SELECT schemaname AS schema, sequencename AS name, last_value::text AS value FROM pg_sequences n
    WHERE last_value IS NOT NULL AND (schemaname = 'public' OR starts_with(schemaname, 'ext_'))`
  const schemas: Schema[] = []
  for (const name of [...new Set(tables.map((t) => t.schema))]) {
    const own = tables.filter((t) => t.schema === name)
    // Not something Phurmur made.
    if (!own.some((t) => t.name === '_migrations')) continue
    const migrations = await tx<{ name: string }[]>`SELECT name FROM ${tx(`${name}._migrations`)} ORDER BY name`
    const schema: Schema = {
      name, migrations: migrations.map((m) => m.name), tables: [],
      sequences: sequences.filter((s) => s.schema === name).map((s) => ({ name: s.name, value: s.value })),
    }
    for (const t of own) {
      if (t.name === '_migrations' || !t.columns.length || (name === 'public' && EMPTY.includes(t.name))) continue
      const file = `${schemas.length}-${schema.tables.length}.copy`
      await saveFile(join(folder, file), await tx`COPY ${tx(`${name}.${t.name}`)} (${tx(t.columns)}) TO STDOUT`.readable())
      schema.tables.push({ name: t.name, columns: t.columns, file })
    }
    schemas.push(schema)
  }
  return schemas
})

/**
 * Replaces everything in the database, all or nothing. dirs says where the migrations of a schema are, and
 * null leaves an extension's data out. Returns what could not be put back.
 */
export const load = (sql: Sql, schemas: Schema[], folder: string, dirs: (schema: string) => string | null): Promise<string[]> => sql.begin(async (tx) => {
  const problems: string[] = []
  await tx`SELECT pg_advisory_xact_lock(7340001)`
  for (const { name } of await tx<{ name: string }[]>`SELECT nspname AS name FROM pg_namespace WHERE starts_with(nspname, 'ext_')`) await tx`DROP SCHEMA ${tx(name)} CASCADE`
  for (const { name } of await tx<{ name: string }[]>`
    SELECT c.relname AS name FROM pg_class c WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_depend WHERE objid = c.oid AND deptype = 'e')`) await tx`DROP TABLE IF EXISTS ${tx(`public.${name}`)} CASCADE`
  for (const { name } of await tx<{ name: string }[]>`
    SELECT p.oid::regprocedure::text AS name FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_depend WHERE objid = p.oid AND deptype = 'e')`) await tx.unsafe(`DROP FUNCTION IF EXISTS ${name} CASCADE`)

  const loading: Schema[] = []
  // First the forum's own tables, because those of extensions refer to them.
  for (const schema of [...schemas].sort((a, b) => Number(b.name === 'public') - Number(a.name === 'public'))) {
    const dir = dirs(schema.name)
    const files = dir ? await filesIn(dir) : []
    if (!dir || (schema.name !== 'public' && schema.migrations.some((m) => !files.includes(m)))) {
      problems.push(`${schema.name}: the files of this extension are missing, so its data was left out`)
      continue
    }
    await migrateIn(tx, dir, schema.name, schema.migrations)
    loading.push(schema)
  }
  await tx`SET LOCAL search_path = public`
  await tx`SET LOCAL datestyle = 'ISO'`

  // Without the references between tables, they can be filled in any order.
  const references = await tx<{ on: string; name: string; definition: string }[]>`
    SELECT c.conrelid::regclass::text AS on, quote_ident(c.conname) AS name, pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND ${ours(tx)}`
  for (const r of references) await tx.unsafe(`ALTER TABLE ${r.on} DROP CONSTRAINT ${r.name}`)
  const found = await tx<{ schema: string; name: string }[]>`
    SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND c.relname <> '_migrations' AND ${ours(tx)}`
  for (const t of found) {
    const table = tx(`${t.schema}.${t.name}`)
    // Migrations can have put rows in.
    await tx`TRUNCATE ${table}`
    await tx`ALTER TABLE ${table} DISABLE TRIGGER USER`
  }
  for (const schema of loading) {
    for (const t of schema.tables) {
      if (!found.some((x) => x.schema === schema.name && x.name === t.name)) {
        problems.push(`${schema.name}.${t.name}: no migration makes this table, so it was left out`)
        continue
      }
      const into = await tx`COPY ${tx(`${schema.name}.${t.name}`)} (${tx(t.columns)}) FROM STDIN`.writable()
      await pipeline(createReadStream(join(folder, t.file)), into)
    }
    for (const s of schema.sequences) {
      await tx`SELECT setval(c.oid, ${s.value}) FROM pg_class c WHERE c.relkind = 'S' AND c.relname = ${s.name} AND c.relnamespace = ${schema.name}::text::regnamespace`
    }
  }
  for (const t of found) await tx`ALTER TABLE ${tx(`${t.schema}.${t.name}`)} ENABLE TRIGGER USER`
  for (const r of references) await tx.unsafe(`ALTER TABLE ${r.on} ADD CONSTRAINT ${r.name} ${r.definition}`)
  // Nobody should get an old message, or a link that no longer works.
  await tx`DELETE FROM public.jobs WHERE name IN ('mail', 'notices')`
  return problems
})
