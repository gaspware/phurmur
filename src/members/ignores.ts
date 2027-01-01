import type { Forum } from '../core/forum.ts'
import type { Db } from '../db/client.ts'

/** Leaves out what members wrote whom this person ignores. Table t or p has an author_id. */
export const notIgnored = (db: Db, table: 't' | 'p', userId: string | null | undefined) => (!userId ? db`true`
  : db`NOT EXISTS (SELECT 1 FROM ignores i WHERE i.user_id = ${userId} AND i.ignored_id = ${db(table)}.author_id)`)

export const listIgnored = (db: Db, userId: string) => db<{ id: string; username: string }[]>`
  SELECT u.id, u.username FROM ignores i JOIN users u ON u.id = i.ignored_id WHERE i.user_id = ${userId} ORDER BY lower(u.username)`
/** Who of all members ignores this one. */
export const ignoredBy = async (db: Db, memberId: string) =>
  new Set((await db<{ id: string }[]>`SELECT user_id AS id FROM ignores WHERE ignored_id = ${memberId}`).map((x) => x.id))
export const setIgnored = (db: Db, userId: string, other: string, on: boolean) => (on
  ? db`INSERT INTO ignores (user_id, ignored_id) VALUES (${userId}, ${other}) ON CONFLICT DO NOTHING`
  : db`DELETE FROM ignores WHERE user_id = ${userId} AND ignored_id = ${other}`)

/** What those who run the forum say has to reach everyone. */
export async function mayBeIgnored({ sql, permissions }: Forum, memberId: string) {
  const groups = permissions.groupsOf((await sql<{ id: string }[]>`SELECT group_id AS id FROM user_groups WHERE user_id = ${memberId}`).map((x) => x.id))
  return !groups.some((g) => g.system === 'admins') && !permissions.can(groups, 'members.warn') && !permissions.sections.some((id) => permissions.can(groups, 'moderate', id))
}
