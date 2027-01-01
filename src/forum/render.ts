import { possibleMentions, renderMarkdown, type Env } from '../core/markdown.ts'
import type { Db } from '../db/client.ts'

/** Turns posts into HTML, with links for the members they mention. One query for all of them. */
export async function renderBodies(db: Db, bodies: string[], more: Omit<Env, 'members'> = {}): Promise<string[]> {
  const names = [...new Set(bodies.flatMap(possibleMentions))]
  const members = new Set(names.length === 0 ? [] : (await db<{ name: string }[]>`
    SELECT lower(username) AS name FROM users WHERE lower(username) = ANY (${names}) AND email_confirmed_at IS NOT NULL
    UNION ALL SELECT username FROM old_usernames WHERE username = ANY (${names})`).map((u) => u.name))
  return bodies.map((body) => renderMarkdown(body, { ...more, members }))
}
