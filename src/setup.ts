import { hashPassword } from './auth.ts'
import type { Sql } from './db.ts'
import { addSection } from './forum.ts'
import { saveSettings } from './settings.ts'

export async function hasUsers(sql: Sql): Promise<boolean> {
  const [row] = await sql<{ found: boolean }[]>`SELECT EXISTS (SELECT 1 FROM users) AS found`
  return row!.found
}

/** Creates the first admin. Returns the new id, or null when someone was there first. */
export async function completeSetup(
  sql: Sql,
  input: { forumName: string; username: string; email: string; password: string },
): Promise<string | null> {
  const hash = await hashPassword(input.password)
  return await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(7340002)`
    if (await hasUsers(tx as unknown as Sql)) return null
    const [user] = await tx<{ id: string }[]>`
      INSERT INTO users (username, email, password_hash, role)
      VALUES (${input.username}, ${input.email}, ${hash}, 'admin') RETURNING id`
    await saveSettings(tx as unknown as Sql, { name: input.forumName })
    await addSection(tx as unknown as Sql, 'General', 'Anything that has no other place.')
    return user!.id
  })
}
