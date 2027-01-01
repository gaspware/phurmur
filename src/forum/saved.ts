import type { Db } from '../db/client.ts'
import { PAGE_SIZE, postColumns, type Post } from './queries.ts'

export const setSaved = (db: Db, userId: string, postId: string, on: boolean) => (on
  ? db`INSERT INTO saved_posts (user_id, post_id) VALUES (${userId}, ${postId}) ON CONFLICT DO NOTHING`
  : db`DELETE FROM saved_posts WHERE user_id = ${userId} AND post_id = ${postId}`)
/** Which of these posts a member saved. */
export const savedOf = async (db: Db, userId: string | undefined, postIds: string[]) => new Set(!userId || !postIds.length ? []
  : (await db<{ id: string }[]>`SELECT post_id AS id FROM saved_posts WHERE user_id = ${userId} AND post_id = ANY (${postIds}::bigint[])`).map((x) => x.id))

export type Saved = Post & { title: string; section: string }
/** One page of what a member saved, the last one first. What they can't see any more is left out. */
export async function listSaved(db: Db, userId: string, sections: string[], page: number) {
  const from = db`FROM saved_posts v JOIN posts p ON p.id = v.post_id JOIN topics t ON t.id = p.topic_id JOIN sections s ON s.id = t.section_id
    LEFT JOIN users u ON u.id = p.author_id
    WHERE v.user_id = ${userId} AND p.state = 'shown' AND t.state = 'shown' AND t.section_id = ANY (${sections}::bigint[])`
  const [count] = await db<{ n: number }[]>`SELECT count(*)::int AS n ${from}`
  const posts = await db<Saved[]>`SELECT ${postColumns(db)}, t.title, s.name AS section ${from}
    ORDER BY v.created_at DESC, p.id DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`
  return { posts, total: count!.n }
}
