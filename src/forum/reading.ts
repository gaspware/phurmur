import type { Db } from '../db/client.ts'
import { notIgnored } from '../members/ignores.ts'
import { topicColumns, type Reader, readable, type Topic } from './queries.ts'

/** Topics without a new post for this long count as read, so the list stays useful and quick. */
const DAYS = 60

/** Whether topic t has something new for a member. */
export const isUnread = (db: Db, userId: string) => db`(t.state = 'shown' AND t.last_post_at > greatest(
  now() - ${DAYS} * interval '1 day',
  (SELECT all_read_at FROM users WHERE id = ${userId}),
  (SELECT read_at FROM topic_reads WHERE user_id = ${userId} AND topic_id = t.id)) AND ${notIgnored(db, 't', userId)})`

/** Which of these topics have something new. */
export const unreadOf = async (db: Db, userId: string | undefined, topicIds: string[]) => new Set(!userId || !topicIds.length ? []
  : (await db<{ id: string }[]>`SELECT t.id FROM topics t WHERE t.id = ANY (${topicIds}::bigint[]) AND ${isUnread(db, userId)}`).map((x) => x.id))

/** Which sections have something new. */
export const unreadSections = async (db: Db, userId: string | undefined) => new Set(!userId ? []
  : (await db<{ id: string }[]>`SELECT DISTINCT t.section_id AS id FROM topics t WHERE ${isUnread(db, userId)}`).map((x) => x.id))

export const listUnread = (db: Db, userId: string, sections: string[], limit: number) => db<Topic[]>`
  SELECT ${topicColumns(db)} FROM topics t LEFT JOIN users u ON u.id = t.author_id
  WHERE t.section_id = ANY (${sections}::bigint[]) AND ${isUnread(db, userId)}
  ORDER BY t.last_post_at DESC, t.id DESC LIMIT ${limit}`

/** The number of the first post a member hasn’t read, leaving out their own, or null when they have read everything. */
export async function firstUnread(db: Db, userId: string, topicId: string, reader: Reader): Promise<number | null> {
  const [row] = await db<{ number: number | null }[]>`
    SELECT min(p.number) AS number FROM posts p
    WHERE p.topic_id = ${topicId} AND ${readable(db, 'p', reader)} AND p.author_id IS DISTINCT FROM ${userId} AND p.created_at > greatest(
      (SELECT all_read_at FROM users WHERE id = ${userId}),
      (SELECT read_at FROM topic_reads WHERE user_id = ${userId} AND topic_id = ${topicId}))`
  return row?.number ?? null
}

/** Remembers that a member has seen a topic up to a post, and settles the notifications about what they saw. */
export async function markRead(db: Db, userId: string, topicId: string, upTo: number) {
  await db`
    INSERT INTO topic_reads AS r (user_id, topic_id, read_at)
    SELECT ${userId}, ${topicId}, max(created_at) FROM posts
    WHERE topic_id = ${topicId} AND number <= ${upTo} AND (state = 'shown' OR number = 1) HAVING count(*) > 0
    ON CONFLICT (user_id, topic_id) DO UPDATE SET read_at = excluded.read_at WHERE r.read_at < excluded.read_at`
  await db`UPDATE notifications n SET seen_at = now() FROM posts p
    WHERE p.id = n.post_id AND n.user_id = ${userId} AND n.seen_at IS NULL AND p.topic_id = ${topicId} AND p.number <= ${upTo}`
}

export const markAllRead = async (db: Db, userId: string) => {
  await db`UPDATE users SET all_read_at = now() WHERE id = ${userId}`
  await db`DELETE FROM topic_reads WHERE user_id = ${userId}`
}

export const follows = async (db: Db, userId: string, topicId: string) =>
  (await db`SELECT 1 FROM follows WHERE user_id = ${userId} AND topic_id = ${topicId}`).length > 0
export const setFollow = (db: Db, userId: string, topicId: string, on: boolean) => (on
  ? db`INSERT INTO follows (user_id, topic_id) VALUES (${userId}, ${topicId}) ON CONFLICT DO NOTHING`
  : db`DELETE FROM follows WHERE user_id = ${userId} AND topic_id = ${topicId}`)
