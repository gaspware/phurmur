import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import { groupName } from '../core/permissions.ts'

/**
 * Groups that members join by themselves, so people who have been around for a while may do more. The "levels" job runs
 * every hour. Those an admin put in a group stay there, whatever the numbers say.
 */
export async function updateLevels(forum: Forum) {
  const { sql } = forum
  return sql.begin(async (tx) => {
    const groups = await tx`SELECT id FROM groups WHERE auto_days IS NOT NULL AND system IS NULL FOR UPDATE`
    if (!groups.length) return []
    await tx`CREATE TEMPORARY TABLE fits ON COMMIT DROP AS
      WITH wrote AS (SELECT p.author_id AS id, count(*) AS n FROM posts p JOIN topics t ON t.id = p.topic_id
        WHERE p.state = 'shown' AND t.state = 'shown' AND p.author_id IS NOT NULL GROUP BY p.author_id)
      SELECT u.id AS user_id, g.id AS group_id FROM groups g JOIN users u ON u.created_at <= now() - g.auto_days * interval '1 day'
      LEFT JOIN wrote w ON w.id = u.id
      WHERE g.auto_days IS NOT NULL AND g.system IS NULL AND u.email_confirmed_at IS NOT NULL AND coalesce(w.n, 0) >= g.auto_posts
        AND (u.suspended_until IS NULL OR u.suspended_until <= now())
        AND (g.auto_clean = 0 OR NOT EXISTS (SELECT 1 FROM warnings x WHERE x.user_id = u.id AND x.created_at > now() - g.auto_clean * interval '1 day'))`
    await tx`DELETE FROM user_groups m WHERE by_itself AND NOT EXISTS (SELECT 1 FROM fits f WHERE f.user_id = m.user_id AND f.group_id = m.group_id)`
    return tx<{ userId: string; groupId: string }[]>`INSERT INTO user_groups (user_id, group_id, by_itself) SELECT user_id, group_id, true FROM fits
      ON CONFLICT DO NOTHING RETURNING user_id AS "userId", group_id AS "groupId"`
  })
}

/** The "levels" job. Members hear about it here, and not when an admin has just set a group up. */
export async function levelsJob(forum: Forum) {
  const { sql, permissions } = forum
  for (const { userId, groupId } of await updateLevels(forum)) {
    const group = permissions.groups.find((g) => g.id === groupId)
    if (!group) continue
    await forum.notices.added(await sql`INSERT INTO notifications (user_id, kind, text, path)
      SELECT id, 'group', ${group.name}, '/u/' || username FROM users WHERE id = ${userId} RETURNING id, user_id AS "userId"`)
  }
}

/** What the admin gets with one button, to start from. */
export const usualLevels = () => [
  { name: t('Regulars'), days: 14, posts: 10, clean: 30 },
  { name: t('Veterans'), days: 180, posts: 200, clean: 90 },
]

/** The group to show beside each member's name: who runs the forum first, and then the level that takes longest. */
export async function titlesOf(forum: Forum, userIds: (string | null)[]): Promise<Map<string, string>> {
  const rank = { admins: 3e9, moderators: 2e9, members: 1e9, guests: 0 }
  const shown = forum.permissions.groups.filter((g) => g.shown).sort((a, b) => (b.system ? rank[b.system] : (b.autoDays ?? 0)) - (a.system ? rank[a.system] : (a.autoDays ?? 0)))
  const ids = [...new Set(userIds.filter((x) => x !== null))]
  if (!shown.length || !ids.length) return new Map()
  const rows = await forum.sql<{ id: string; groups: string[] }[]>`SELECT user_id AS id, array_agg(group_id) AS groups FROM user_groups
    WHERE user_id = ANY (${ids}::bigint[]) AND group_id = ANY (${shown.map((g) => g.id)}::bigint[]) GROUP BY user_id`
  return new Map(rows.map((r) => [r.id, groupName(shown.find((g) => r.groups.includes(g.id))!)]))
}
