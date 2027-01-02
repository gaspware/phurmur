import { excerpt, firstImage } from '../core/markdown.ts'
import { keepUploads } from '../core/uploads.ts'
import type { Db, Sql } from '../db/client.ts'
import { notIgnored } from '../members/ignores.ts'
import { setTags } from './tags.ts'

export const PAGE_SIZE = 20
export const pageOf = (number: number) => Math.max(1, Math.ceil(number / PAGE_SIZE))

export type Section = {
  id: string; parentId: string | null; slug: string; name: string; description: string; position: number
  /** An emoji or two letters, and the name of a colour. Both may be empty. */
  icon: string; colour: string
  /** The id of the extension it belongs to. Such a section isn't in the lists of sections. */
  extension: string | null
}
export type SectionSummary = Section & { topics: number; posts: number; lastPostAt: Date | null }
/** waiting: only the author and moderators see it, until it is approved. hidden: only moderators. */
export type State = 'shown' | 'waiting' | 'hidden'
export type Topic = {
  id: string; sectionId: string; title: string; state: State; pinned: boolean; locked: boolean
  authorId: string | null; author: string | null
  createdAt: Date; lastPostAt: Date; replyCount: number
}
export type Post = {
  id: string; topicId: string; number: number
  authorId: string | null; author: string | null
  /** The address of the author's picture. */
  avatar: string | null
  body: string; createdAt: Date; editedAt: Date | null; state: State
}
/** Who is reading, as far as it decides what they see inside a section. */
export type Reader = { id: string | null; moderator: boolean }

export const slugify = (text: string) =>
  text.normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f]/g, '').replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')

export const topicPath = (t: { id: string; title: string }) => `/t/${t.id}/${slugify(t.title) || 'topic'}`
export const postPath = (t: { id: string; title: string }, number: number) => {
  const page = pageOf(number)
  return `${topicPath(t)}${page > 1 ? `?page=${page}` : ''}#post-${number}`
}

const sectionColumns = (db: Db) => db`s.id, s.parent_id AS "parentId", s.slug, s.name, s.description, s.position, s.icon, s.colour, s.extension`
export const topicColumns = (db: Db) => db`t.id, t.section_id AS "sectionId", t.title, t.author_id AS "authorId",
  u.username AS author, t.created_at AS "createdAt", t.last_post_at AS "lastPostAt", t.reply_count AS "replyCount",
  t.state, t.pinned, t.locked`
export const postColumns = (db: Db) => db`p.id, p.topic_id AS "topicId", p.number, p.author_id AS "authorId",
  u.username AS author, '/uploads/' || u.avatar AS avatar, p.body, p.created_at AS "createdAt", p.edited_at AS "editedAt", p.state`

/** What a reader may see of topics (t) or posts (p). */
export const readable = (db: Db, table: 't' | 'p', { id, moderator }: Reader) => (moderator ? db`true`
  : id ? db`(${db(table)}.state = 'shown' OR (${db(table)}.state = 'waiting' AND ${db(table)}.author_id = ${id}))`
  : db`${db(table)}.state = 'shown'`)

export const listSections = (db: Db) => db<SectionSummary[]>`
  SELECT ${sectionColumns(db)}, count(t.id)::int AS topics, coalesce(sum(t.reply_count + 1), 0)::int AS posts, max(t.last_post_at) AS "lastPostAt"
  FROM sections s LEFT JOIN topics t ON t.section_id = s.id AND t.state = 'shown'
  GROUP BY s.id ORDER BY s.position, s.id`

/** The member who wrote the last post people can see in topic t. */
const lastPoster = (db: Db) => db`LEFT JOIN LATERAL (
    SELECT p.author_id FROM posts p WHERE p.topic_id = t.id AND p.state = 'shown' ORDER BY p.number DESC LIMIT 1
  ) l ON true LEFT JOIN users lu ON lu.id = l.author_id`
const lastPosterColumns = (db: Db) => db`lu.username AS "lastAuthor", '/uploads/' || lu.avatar AS "lastAvatar"`

export type LatestTopic = { id: string; sectionId: string; title: string; lastPostAt: Date; lastAuthor: string | null; lastAvatar: string | null }
/** The topic with the newest post in each of these sections. */
export const latestTopics = (db: Db, sections: string[], readerId?: string) => db<LatestTopic[]>`
  SELECT t.id, t.section_id AS "sectionId", t.title, t.last_post_at AS "lastPostAt", ${lastPosterColumns(db)}
  FROM unnest(${sections}::bigint[]) s (id)
  JOIN LATERAL (SELECT * FROM topics t WHERE section_id = s.id AND state = 'shown' AND ${notIgnored(db, 't', readerId)} ORDER BY last_post_at DESC, id DESC LIMIT 1) t ON true
  ${lastPoster(db)}`

export type TopicExtras = { avatar: string | null; lastAuthor: string | null; lastAvatar: string | null; excerpt: string; image: string | null }
/** What topic lists show besides the topic itself. The start of the first post only when asked for. */
export async function topicExtras(db: Db, ids: string[], withText: boolean) {
  const rows = !ids.length ? [] : await db<(Omit<TopicExtras, 'excerpt' | 'image'> & { id: string; body: string })[]>`
    SELECT t.id, '/uploads/' || u.avatar AS avatar, ${lastPosterColumns(db)},
      ${withText ? db`(SELECT left(body, 3000) FROM posts WHERE topic_id = t.id AND number = 1)` : db`''`} AS body
    FROM topics t LEFT JOIN users u ON u.id = t.author_id ${lastPoster(db)} WHERE t.id = ANY (${ids}::bigint[])`
  return new Map(rows.map(({ id, body, ...x }): [string, TopicExtras] => [id, { ...x, excerpt: excerpt(body, 180), image: firstImage(body) }]))
}

export async function findSection(db: Db, by: { slug: string } | { id: string }) {
  const [row] = await db<Section[]>`
    SELECT ${sectionColumns(db)} FROM sections s WHERE ${'slug' in by ? db`s.slug = ${by.slug}` : db`s.id = ${by.id}`}`
  return row ?? null
}

/** One page of a section, pinned topics first, and how many topics there are. */
export async function listTopics(db: Db, sectionId: string, page: number, reader: Reader) {
  // Moderators see everything in their sections, also from members they ignore.
  const where = db`t.section_id = ${sectionId} AND ${readable(db, 't', reader)} AND ${notIgnored(db, 't', reader.moderator ? null : reader.id)}`
  const [count] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM topics t WHERE ${where}`
  const topics = await db<Topic[]>`
    SELECT ${topicColumns(db)} FROM topics t LEFT JOIN users u ON u.id = t.author_id
    WHERE ${where}
    ORDER BY t.pinned DESC, t.last_post_at DESC, t.id DESC
    LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`
  return { topics, total: count!.n }
}

export type TopicSearch = {
  ids?: string[]; sections?: string[]; authorId?: string; pinned?: boolean; limit: number
  /** new: newest first. active: latest reply first. popular: most replies first. */
  order?: 'new' | 'active' | 'popular'
  /** Only topics with a post in the last days. */
  days?: number
  unanswered?: boolean
  tag?: string
  offset?: number
  /** Leaves out topics by members this one ignores. */
  readerId?: string
}
/** Shown topics across sections, newest first unless told otherwise. */
export const findTopics = (db: Db, { ids, sections, authorId, limit, order = 'new', days, unanswered, pinned, tag, offset = 0, readerId }: TopicSearch) => db<Topic[]>`
  SELECT ${topicColumns(db)} FROM topics t LEFT JOIN users u ON u.id = t.author_id
  WHERE t.state = 'shown'
    ${ids ? db`AND t.id = ANY (${ids}::bigint[])` : db``}
    ${sections ? db`AND t.section_id = ANY (${sections}::bigint[])` : db``}
    ${authorId ? db`AND t.author_id = ${authorId}` : db``}
    ${days ? db`AND t.last_post_at > now() - ${days} * interval '1 day'` : db``}
    ${unanswered ? db`AND t.reply_count = 0` : db``}
    ${pinned === undefined ? db`` : db`AND t.pinned = ${pinned}`}
    ${tag ? db`AND t.id IN (SELECT topic_id FROM topic_tags WHERE tag_id = ${tag})` : db``}
    AND ${notIgnored(db, 't', readerId)}
  ORDER BY ${{ new: db`t.id DESC`, active: db`t.last_post_at DESC, t.id DESC`, popular: db`t.reply_count DESC, t.id DESC` }[order]}
  LIMIT ${limit} OFFSET ${offset}`

export const countTagged = async (db: Db, tagId: string, sections: string[], readerId?: string) => (await db<{ n: number }[]>`
  SELECT count(*)::int AS n FROM topic_tags x JOIN topics t ON t.id = x.topic_id
  WHERE x.tag_id = ${tagId} AND t.state = 'shown' AND t.section_id = ANY (${sections}::bigint[]) AND ${notIgnored(db, 't', readerId)}`)[0]!.n

/** A sitemap file holds at most 50,000 addresses. Each part covers as many topic numbers, so a part stays the same. */
const MAP_PART = 20_000
export const mapParts = async (db: Db, sections: string[]) => (await db<{ part: string }[]>`
  SELECT DISTINCT id / ${MAP_PART} AS part FROM topics WHERE state = 'shown' AND section_id = ANY (${sections}::bigint[]) ORDER BY part`).map((x) => x.part)
export const mapTopics = (db: Db, sections: string[], part: number) => db<{ id: string; title: string; changedAt: Date }[]>`
  SELECT id, title, greatest(last_post_at, (SELECT edited_at FROM posts WHERE topic_id = topics.id AND number = 1)) AS "changedAt" FROM topics
  WHERE state = 'shown' AND section_id = ANY (${sections}::bigint[]) AND id >= ${part * MAP_PART} AND id < ${(part + 1) * MAP_PART} ORDER BY id`

/** Topics and posts in each section. */
export const countPosts = (db: Db) => db<{ sectionId: string; topics: number; posts: number }[]>`
  SELECT section_id AS "sectionId", count(*)::int AS topics, sum(reply_count + 1)::int AS posts FROM topics WHERE state = 'shown' GROUP BY section_id`

export async function findTopic(db: Db, id: string) {
  const [row] = await db<Topic[]>`
    SELECT ${topicColumns(db)} FROM topics t LEFT JOIN users u ON u.id = t.author_id WHERE t.id = ${id}`
  return row ?? null
}

/** Where a topic that was merged into another went. */
export const mergedInto = async (db: Db, id: string) =>
  (await db<{ id: string }[]>`SELECT topic_id AS id FROM merged_topics WHERE id = ${id}`)[0]?.id ?? null

export const listPosts = (db: Db, topicId: string, page: number, reader: Reader) => db<Post[]>`
  SELECT ${postColumns(db)} FROM posts p LEFT JOIN users u ON u.id = p.author_id
  WHERE p.topic_id = ${topicId} AND p.number > ${(page - 1) * PAGE_SIZE} AND p.number <= ${page * PAGE_SIZE}
    AND ${readable(db, 'p', reader)}
  ORDER BY p.number`

/** The first post of each of these topics, when everyone can see it. */
export const openingPosts = (db: Db, topicIds: string[]) => db<Post[]>`
  SELECT ${postColumns(db)} FROM posts p JOIN topics t ON t.id = p.topic_id LEFT JOIN users u ON u.id = p.author_id
  WHERE p.topic_id = ANY (${topicIds}::bigint[]) AND p.number = 1 AND p.state = 'shown' AND t.state = 'shown'`

/** The number of the last post a reader sees, which decides how many pages there are. */
export const lastNumber = async (db: Db, topicId: string, reader: Reader) =>
  (await db<{ n: number }[]>`SELECT coalesce(max(p.number), 1) AS n FROM posts p WHERE p.topic_id = ${topicId} AND ${readable(db, 'p', reader)}`)[0]!.n

/** The number of the last post everyone can see. */
export const lastShown = async (db: Db, topicId: string) =>
  (await db<{ n: number }[]>`SELECT coalesce(max(number), 0) AS n FROM posts WHERE topic_id = ${topicId} AND state = 'shown'`)[0]!.n

export async function findPost(db: Db, id: string) {
  const [row] = await db<Post[]>`
    SELECT ${postColumns(db)} FROM posts p LEFT JOIN users u ON u.id = p.author_id WHERE p.id = ${id}`
  return row ?? null
}

export async function findFirstPost(db: Db, topicId: string) {
  const [row] = await db<Post[]>`
    SELECT ${postColumns(db)} FROM posts p LEFT JOIN users u ON u.id = p.author_id WHERE p.topic_id = ${topicId} AND p.number = 1`
  return row ?? null
}

const autoFollow = (db: Db, userId: string | null, topicId: string) => db`
  INSERT INTO follows (user_id, topic_id) SELECT id, ${topicId} FROM users WHERE id = ${userId} AND auto_follow ON CONFLICT DO NOTHING`

/** Changes a post, and the title when it is a topic's first one. Keeps what it said before. */
export const editPost = (sql: Sql, editorId: string, post: Post, next: { title: string | null; body: string; tags?: string[] }): Promise<boolean> => sql.begin(async (tx) => {
  // Locked, so two edits at once each keep the version they replace.
  const [old] = await tx<{ body: string; title: string }[]>`
    SELECT p.body, t.title FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ${post.id} FOR UPDATE`
  const title = post.number === 1 ? next.title : null
  if (old && post.number === 1 && next.tags) await setTags(tx, post.topicId, next.tags)
  if (!old || (old.body === next.body && (title === null || old.title === title))) return false
  await tx`INSERT INTO post_edits (post_id, editor_id, title, body) VALUES (${post.id}, ${editorId}, ${title === null ? null : old.title}, ${old.body})`
  if (title !== null && title !== old.title) await tx`UPDATE topics SET title = ${title} WHERE id = ${post.topicId}`
  await tx`UPDATE posts SET body = ${next.body}, edited_at = now() WHERE id = ${post.id}`
  await keepUploads(tx, post.id, next.body)
  return true
})

export type Edit = { at: Date; editor: string | null; title: string | null; body: string }
/** What a post said before each edit, newest first. */
export const listEdits = (db: Db, postId: string) => db<Edit[]>`
  SELECT e.at, u.username AS editor, e.title, e.body FROM post_edits e LEFT JOIN users u ON u.id = e.editor_id
  WHERE e.post_id = ${postId} ORDER BY e.id DESC`

export const firstPosts = (db: Db, topicIds: string[]) => db<Post[]>`
  SELECT ${postColumns(db)} FROM posts p LEFT JOIN users u ON u.id = p.author_id WHERE p.topic_id = ANY (${topicIds}::bigint[]) AND p.number = 1`

/** With a hold, the post waits for a moderator. The text says why. */
type NewPost = { authorId: string | null; body: string; hold?: string | null }

export async function createTopic(sql: Sql, { hold, ...input }: NewPost & { sectionId: string; title: string; tags?: string[] }) {
  const id = await sql.begin(async (tx) => {
    const [topic] = await tx<{ id: string }[]>`INSERT INTO topics (section_id, author_id, title, state, hold_reason)
      VALUES (${input.sectionId}, ${input.authorId}, ${input.title}, ${hold ? 'waiting' : 'shown'}, ${hold ?? null}) RETURNING id`
    const [post] = await tx<{ id: string }[]>`INSERT INTO posts (topic_id, number, author_id, body) VALUES (${topic!.id}, 1, ${input.authorId}, ${input.body}) RETURNING id`
    await keepUploads(tx, post!.id, input.body)
    if (input.tags?.length) await setTags(tx, topic!.id, input.tags)
    await autoFollow(tx, input.authorId, topic!.id)
    return topic!.id
  })
  return (await findTopic(sql, id))!
}

/** Adds a reply. Returns null when the topic is gone. */
export async function createReply(sql: Sql, { hold, ...input }: NewPost & { topicId: string }) {
  const id = await sql.begin(async (tx) => {
    // The update locks the topic, so two replies can't get the same number.
    const [topic] = await tx<{ number: number }[]>`
      UPDATE topics SET last_number = last_number + 1 ${hold ? tx`` : tx`, reply_count = reply_count + 1, last_post_at = now()`}
      WHERE id = ${input.topicId} RETURNING last_number AS number`
    if (!topic) return null
    const [post] = await tx<{ id: string }[]>`INSERT INTO posts (topic_id, number, author_id, body, state, hold_reason)
      VALUES (${input.topicId}, ${topic.number}, ${input.authorId}, ${input.body}, ${hold ? 'waiting' : 'shown'}, ${hold ?? null}) RETURNING id`
    await keepUploads(tx, post!.id, input.body)
    await autoFollow(tx, input.authorId, input.topicId)
    return post!.id
  })
  return id ? findPost(sql, id) : null
}
