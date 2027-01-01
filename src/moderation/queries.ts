import type { Db, Sql } from '../db/client.ts'
import type { Member } from '../extensions/api.ts'
import type { Post, State, Topic } from '../forum/queries.ts'

export type Action =
  | 'approve' | 'hide' | 'show' | 'delete' | 'pin' | 'unpin' | 'lock' | 'unlock' | 'move' | 'merge' | 'dismiss'
  | 'edit' | 'withdraw' | 'warn' | 'suspend' | 'unsuspend' | 'remove' | 'extension' | 'dismiss-message' | 'two-step-off'
  | 'rename' | 'email-change' | 'spammer' | 'split' | 'move-posts'
/** What is done to a member, and not in a section. */
export const memberActions: Action[] = ['warn', 'suspend', 'unsuspend', 'remove', 'dismiss-message', 'two-step-off', 'rename', 'email-change', 'spammer']
type Entry = {
  actorId: string; action: Action; subject: string; detail?: string
  sectionId?: string | null; topicId?: string | null; postId?: string | null; userId?: string | null
}
export const log = (db: Db, e: Entry) => db`
  INSERT INTO moderation_log (actor_id, action, subject, detail, section_id, topic_id, post_id, user_id)
  VALUES (${e.actorId}, ${e.action}, ${e.subject}, ${e.detail ?? ''}, ${e.sectionId ?? null}, ${e.topicId ?? null}, ${e.postId ?? null}, ${e.userId ?? null})`

/** Counts again what is shown, after posts were hidden, shown, moved or deleted. */
export const recount = (db: Db, topicIds: string[]) => db`
  UPDATE topics t SET
    reply_count = (SELECT count(*) FROM posts WHERE topic_id = t.id AND number > 1 AND state = 'shown'),
    last_post_at = coalesce((SELECT max(created_at) FROM posts WHERE topic_id = t.id AND state = 'shown'), t.created_at),
    last_number = greatest(t.last_number, (SELECT max(number) FROM posts WHERE topic_id = t.id))
  WHERE t.id = ANY (${topicIds}::bigint[])`

const closeReports = (db: Db, postIds: string[]) => db`
  UPDATE reports SET handled_at = now() WHERE post_id = ANY (${postIds}::bigint[]) AND handled_at IS NULL`

export const logTopic = (db: Db, actorId: string, action: Action, topic: Topic, detail = '') =>
  log(db, { actorId, action, subject: topic.title, detail, sectionId: topic.sectionId, topicId: topic.id })

export const setFlag = (sql: Sql, actorId: string, topic: Topic, flag: 'pinned' | 'locked', on: boolean) => sql.begin(async (tx) => {
  await tx`UPDATE topics SET ${tx(flag)} = ${on} WHERE id = ${topic.id}`
  await logTopic(tx, actorId, flag === 'pinned' ? (on ? 'pin' : 'unpin') : (on ? 'lock' : 'unlock'), topic)
})

/**
 * Shows or hides a post, or its whole topic when it is the first one.
 * True when it had been waiting and everyone sees it for the first time.
 */
export const setState = (sql: Sql, actorId: string, topic: Topic, post: Post, state: State, as?: Action): Promise<boolean> => sql.begin(async (tx) => {
  const table = post.number === 1 ? 'topics' : 'posts'
  const id = post.number === 1 ? topic.id : post.id
  // Locked first, so two moderators can't both be the one who approved it.
  const [old] = await tx<{ state: State; hold: string | null }[]>`SELECT state, hold_reason AS hold FROM ${tx(table)} WHERE id = ${id} FOR UPDATE`
  if (!old || old.state === state) return false
  await tx`UPDATE ${tx(table)} SET state = ${state} ${state === 'shown' ? tx`, hold_reason = NULL` : tx``} WHERE id = ${id}`
  if (table === 'posts') await recount(tx, [topic.id])
  if (state === 'hidden') await closeReports(tx, [post.id])
  const action = as ?? (state === 'hidden' ? 'hide' : old.state === 'waiting' ? 'approve' : 'show')
  await log(tx, { actorId, action, subject: topic.title, sectionId: topic.sectionId, topicId: topic.id, postId: post.id, userId: post.authorId })
  return state === 'shown' && old.hold !== null
})

/** Removes a post for good, or the whole topic when it is the first one. */
export const remove = (sql: Sql, actorId: string, topic: Topic, post: Post) => sql.begin(async (tx) => {
  await log(tx, { actorId, action: 'delete', subject: topic.title, sectionId: topic.sectionId, userId: post.authorId })
  if (post.number === 1) await tx`DELETE FROM topics WHERE id = ${topic.id}`
  else {
    await tx`DELETE FROM posts WHERE id = ${post.id}`
    await recount(tx, [topic.id])
  }
})

export const moveTopic = (sql: Sql, actorId: string, topic: Topic, to: { id: string; name: string }) => sql.begin(async (tx) => {
  await tx`UPDATE topics SET section_id = ${to.id} WHERE id = ${topic.id}`
  await logTopic(tx, actorId, 'move', { ...topic, sectionId: to.id }, to.name)
})

/** Puts the posts of one topic into another, in the order they were written. Old links lead to the new place. */
export const mergeTopics = (sql: Sql, actorId: string, from: Topic, into: Topic): Promise<boolean> => sql.begin(async (tx) => {
  const ids = [from.id, into.id]
  const found = await tx`SELECT id FROM topics WHERE id = ANY (${ids}::bigint[]) AND state = 'shown' ORDER BY id FOR UPDATE`
  if (found.length !== 2) return false
  await logTopic(tx, actorId, 'merge', into, from.title)
  // First out of the way, because a number can only be used once at any moment.
  await tx`
    UPDATE posts p SET topic_id = ${into.id}, number = o.n + 1000000000
    FROM (SELECT id, row_number() OVER (ORDER BY created_at, id)::int AS n FROM posts WHERE topic_id = ANY (${ids}::bigint[])) o
    WHERE o.id = p.id`
  await tx`UPDATE posts SET number = number - 1000000000 WHERE topic_id = ${into.id}`
  await tx`UPDATE merged_topics SET topic_id = ${into.id} WHERE topic_id = ${from.id}`
  await tx`INSERT INTO follows (user_id, topic_id) SELECT user_id, ${into.id} FROM follows WHERE topic_id = ${from.id} ON CONFLICT DO NOTHING`
  await tx`UPDATE drafts d SET topic_id = ${into.id} WHERE topic_id = ${from.id}
    AND NOT EXISTS (SELECT 1 FROM drafts WHERE user_id = d.user_id AND topic_id = ${into.id})`
  await tx`UPDATE notifications n SET topic_id = ${into.id} WHERE topic_id = ${from.id}
    AND NOT (kind = 'reply' AND seen_at IS NULL AND EXISTS (SELECT 1 FROM notifications WHERE kind = 'reply' AND seen_at IS NULL AND user_id = n.user_id AND topic_id = ${into.id}))`
  await tx`DELETE FROM topics WHERE id = ${from.id}`
  await tx`INSERT INTO merged_topics (id, topic_id) VALUES (${from.id}, ${into.id})`
  await tx`UPDATE topics t SET author_id = p.author_id, created_at = p.created_at, last_number = (SELECT max(number) FROM posts WHERE topic_id = t.id)
    FROM posts p WHERE t.id = ${into.id} AND p.topic_id = t.id AND p.number = 1`
  await recount(tx, [into.id])
  return true
})

/**
 * Takes replies out of a topic and puts them into another one, or into a new topic when into is a title and a section.
 * In the new topic the first of them becomes the first post. Null when something changed in the meantime.
 */
export const movePosts = (
  sql: Sql, actorId: string, from: Topic, postIds: string[], into: Topic | { title: string; sectionId: string },
): Promise<string | null> => sql.begin(async (tx) => {
  const old = 'id' in into ? into : null
  const places = old ? [from.id, old.id] : [from.id]
  const found = await tx`SELECT id FROM topics WHERE id = ANY (${places}::bigint[]) AND state = 'shown' ORDER BY id FOR UPDATE`
  const posts = await tx<{ id: string; authorId: string | null; state: State }[]>`SELECT id, author_id AS "authorId", state FROM posts
    WHERE id = ANY (${postIds}::bigint[]) AND topic_id = ${from.id} AND number > 1 ORDER BY number FOR UPDATE`
  // A topic has the state of its first post, so that one has to be shown.
  if (found.length !== places.length || !posts.length || (!old && posts[0]!.state !== 'shown')) return null
  const ids = posts.map((p) => p.id)
  const to = old?.id ?? (await tx<{ id: string }[]>`INSERT INTO topics (section_id, author_id, title, created_at)
    SELECT ${into.sectionId}, author_id, ${into.title}, created_at FROM posts WHERE id = ${ids[0]!} RETURNING id`)[0]!.id
  // First out of the way, because a number can only be used once at any moment. The first post of a topic stays the first.
  await tx`
    UPDATE posts p SET topic_id = ${to}, number = o.n + 1000000000
    FROM (SELECT id, row_number() OVER (ORDER BY topic_id = ${to} AND number = 1 DESC, created_at, id)::int AS n
      FROM posts WHERE topic_id = ${to} OR id = ANY (${ids}::bigint[])) o
    WHERE o.id = p.id`
  await tx`UPDATE posts SET number = number - 1000000000 WHERE topic_id = ${to}`
  if (!old) {
    await tx`INSERT INTO follows (user_id, topic_id) SELECT DISTINCT u.id, ${to}::bigint FROM posts p JOIN users u ON u.id = p.author_id AND u.auto_follow WHERE p.topic_id = ${to} ON CONFLICT DO NOTHING`
    await tx`INSERT INTO topic_reads (user_id, topic_id, read_at) SELECT user_id, ${to}, read_at FROM topic_reads WHERE topic_id = ${from.id}`
  }
  // A member has one unread notification about replies in a topic, so a second one goes.
  await tx`DELETE FROM notifications n WHERE post_id = ANY (${ids}::bigint[]) AND kind = 'reply' AND seen_at IS NULL
    AND EXISTS (SELECT 1 FROM notifications WHERE kind = 'reply' AND seen_at IS NULL AND user_id = n.user_id AND topic_id = ${to})`
  await tx`UPDATE notifications SET topic_id = ${to} WHERE post_id = ANY (${ids}::bigint[])`
  await recount(tx, [from.id, to])
  await log(tx, { actorId, action: old ? 'move-posts' : 'split', subject: into.title, detail: from.title, sectionId: into.sectionId, topicId: to })
  return to
})

// Reports

export const addReport = (db: Db, postId: string, reporterId: string, reason: string) => db`
  INSERT INTO reports (post_id, reporter_id, reason) VALUES (${postId}, ${reporterId}, ${reason}) ON CONFLICT DO NOTHING`

export const dismissReports = (sql: Sql, actorId: string, topic: Topic, post: Post) => sql.begin(async (tx) => {
  if (!(await closeReports(tx, [post.id])).count) return
  await log(tx, { actorId, action: 'dismiss', subject: topic.title, sectionId: topic.sectionId, topicId: topic.id, postId: post.id, userId: post.authorId })
})

// The moderators' page

const isWaiting = (db: Db) => db`((p.number = 1 AND t.state = 'waiting') OR (p.state = 'waiting' AND t.state <> 'hidden'))`

export async function countOpen(db: Db, sections: string[]) {
  const [row] = await db<{ waiting: number; reports: number }[]>`SELECT
    ((SELECT count(*) FROM topics WHERE state = 'waiting' AND section_id = ANY (${sections}::bigint[]))
      + (SELECT count(*) FROM posts p JOIN topics t ON t.id = p.topic_id
        WHERE p.state = 'waiting' AND t.state <> 'hidden' AND t.section_id = ANY (${sections}::bigint[])))::int AS waiting,
    (SELECT count(DISTINCT r.post_id) FROM reports r JOIN posts p ON p.id = r.post_id JOIN topics t ON t.id = p.topic_id
      WHERE r.handled_at IS NULL AND t.section_id = ANY (${sections}::bigint[]))::int AS reports`
  return row!
}

export type Item = {
  id: string; number: number; body: string; author: string | null; createdAt: Date
  topicId: string; title: string; section: string; reason: string | null
  reports: { reporter: string | null; reason: string }[]
}
const items = (db: Db, where: ReturnType<typeof isWaiting>, sections: string[]) => db<Item[]>`
  SELECT p.id, p.number, p.body, u.username AS author, p.created_at AS "createdAt", t.id AS "topicId", t.title, s.name AS section,
    CASE WHEN p.number = 1 THEN t.hold_reason ELSE p.hold_reason END AS reason,
    (SELECT coalesce(json_agg(json_build_object('reporter', ru.username, 'reason', r.reason) ORDER BY r.id), '[]')
      FROM reports r LEFT JOIN users ru ON ru.id = r.reporter_id WHERE r.post_id = p.id AND r.handled_at IS NULL) AS reports
  FROM posts p JOIN topics t ON t.id = p.topic_id JOIN sections s ON s.id = t.section_id LEFT JOIN users u ON u.id = p.author_id
  WHERE t.section_id = ANY (${sections}::bigint[]) AND ${where}
  ORDER BY p.id LIMIT 50`
export const listWaiting = (db: Db, sections: string[]) => items(db, isWaiting(db), sections)
export const listReported = (db: Db, sections: string[]) =>
  items(db, db`EXISTS (SELECT 1 FROM reports r WHERE r.post_id = p.id AND r.handled_at IS NULL)`, sections)

export type LogEntry = {
  id: string; at: Date; actor: string | null; action: Action; subject: string; detail: string; topicId: string | null; username: string | null
}
/** The newest first, for the given sections, and what was done to members when the reader may do that too. */
export const listLog = (db: Db, sections: string[], members: boolean, before: string | null) => db<LogEntry[]>`
  SELECT l.id, l.at, a.username AS actor, l.action, l.subject, l.detail, l.topic_id AS "topicId", m.username
  FROM moderation_log l LEFT JOIN users a ON a.id = l.actor_id LEFT JOIN users m ON m.id = l.user_id
  WHERE (l.section_id = ANY (${sections}::bigint[]) ${members ? db`OR l.action = ANY (${memberActions})` : db``})
    ${before ? db`AND l.id < ${before}` : db``}
  ORDER BY l.id DESC LIMIT 50`

// Members

export type Warning = { id: string; reason: string; createdAt: Date; seenAt: Date | null }
export const listWarnings = (db: Db, userId: string) => db<Warning[]>`
  SELECT id, reason, created_at AS "createdAt", seen_at AS "seenAt" FROM warnings WHERE user_id = ${userId} ORDER BY id DESC`
export const markWarningsRead = (db: Db, userId: string) => db`UPDATE warnings SET seen_at = now() WHERE user_id = ${userId} AND seen_at IS NULL`

export const FOREVER = new Date('9999-12-31T00:00:00Z')
export async function suspensionOf(db: Db, userId: string): Promise<Date | null> {
  const [row] = await db<{ until: Date | null }[]>`SELECT suspended_until AS until FROM users WHERE id = ${userId} AND suspended_until > now()`
  return row?.until ?? null
}

/** How much someone wrote: topics, replies, and private messages. */
export const countWritten = async (db: Db, userId: string) => (await db<{ topics: number; replies: number; messages: number }[]>`
  SELECT (SELECT count(*)::int FROM topics WHERE author_id = ${userId}) AS topics, (SELECT count(*)::int FROM posts WHERE author_id = ${userId} AND number > 1) AS replies,
    (SELECT count(*)::int FROM messages WHERE author_id = ${userId}) AS messages`)[0]!

/**
 * Warns a member, and suspends them when until is set. Hides what they wrote in the given sections.
 * For a spammer their private messages are deleted too, because there is no hiding those.
 */
export const warn = (
  sql: Sql, actorId: string, member: Member, { reason, until, hideIn, picture, spam }: { reason: string; until: Date | null; hideIn: string[]; picture?: boolean; spam?: boolean },
) => sql.begin(async (tx) => {
  await tx`INSERT INTO warnings (user_id, reason) VALUES (${member.id}, ${reason})`
  if (until) await tx`UPDATE users SET suspended_until = ${until}, suspended_reason = ${reason} WHERE id = ${member.id}`
  await log(tx, { actorId, action: spam ? 'spammer' : until ? 'suspend' : 'warn', subject: member.username, detail: reason, userId: member.id })
  if (picture) await tx`UPDATE users SET avatar = NULL WHERE id = ${member.id}`
  if (spam) await tx`DELETE FROM messages WHERE author_id = ${member.id}`
  if (!hideIn.length) return
  const topics = await tx<{ id: string; title: string; sectionId: string }[]>`
    UPDATE topics SET state = 'hidden' WHERE author_id = ${member.id} AND state <> 'hidden' AND section_id = ANY (${hideIn}::bigint[])
    RETURNING id, title, section_id AS "sectionId"`
  const posts = await tx<{ id: string; topicId: string; title: string; sectionId: string }[]>`
    UPDATE posts p SET state = 'hidden' FROM topics t
    WHERE t.id = p.topic_id AND p.author_id = ${member.id} AND p.number > 1 AND p.state <> 'hidden' AND t.section_id = ANY (${hideIn}::bigint[])
    RETURNING p.id, t.id AS "topicId", t.title, t.section_id AS "sectionId"`
  await recount(tx, [...new Set(posts.map((p) => p.topicId))])
  await closeReports(tx, posts.map((p) => p.id))
  await tx`UPDATE reports SET handled_at = now() WHERE handled_at IS NULL AND post_id IN
    (SELECT id FROM posts WHERE number = 1 AND topic_id = ANY (${topics.map((x) => x.id)}::bigint[]))`
  // One line each, so what was hidden can be found and shown again.
  for (const x of topics) await log(tx, { actorId, action: 'hide', subject: x.title, sectionId: x.sectionId, topicId: x.id, userId: member.id })
  for (const x of posts) await log(tx, { actorId, action: 'hide', subject: x.title, sectionId: x.sectionId, topicId: x.topicId, postId: x.id, userId: member.id })
})

export const endSuspension = (sql: Sql, actorId: string, member: Member) => sql.begin(async (tx) => {
  await tx`UPDATE users SET suspended_until = NULL, suspended_reason = NULL WHERE id = ${member.id}`
  await log(tx, { actorId, action: 'unsuspend', subject: member.username, userId: member.id })
})
