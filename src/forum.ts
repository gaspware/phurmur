import type { Sql } from './db.ts'

export const PAGE_SIZE = 20

export type Section = { id: string; slug: string; name: string; description: string }
export type SectionSummary = Section & { topics: number; last_post_at: Date | null }
export type TopicSummary = {
  id: string; title: string; author: string | null
  created_at: Date; last_post_at: Date; reply_count: number
}
export type Topic = TopicSummary & { section_slug: string; section_name: string }
export type Post = { id: string; body: string; author: string | null; created_at: Date }

export const slugify = (text: string) =>
  text.normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f]/g, '').replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')

export const topicPath = (t: { id: string; title: string }) => `/t/${t.id}/${slugify(t.title) || 'topic'}`

export const pageCount = (items: number) => Math.max(1, Math.ceil(items / PAGE_SIZE))

export const listSections = (sql: Sql) => sql<SectionSummary[]>`
  SELECT s.id, s.slug, s.name, s.description,
    count(t.id)::int AS topics, max(t.last_post_at) AS last_post_at
  FROM sections s LEFT JOIN topics t ON t.section_id = s.id
  GROUP BY s.id ORDER BY s.position, s.id`

export async function findSection(sql: Sql, slug: string) {
  const [row] = await sql<(Section & { topics: number })[]>`
    SELECT id, slug, name, description,
      (SELECT count(*)::int FROM topics WHERE section_id = sections.id) AS topics
    FROM sections WHERE slug = ${slug}`
  return row ?? null
}

/** Adds a section at the end. Returns false when the name gives an address already in use. */
export async function addSection(sql: Sql, name: string, description: string): Promise<boolean> {
  const rows = await sql`
    INSERT INTO sections (slug, name, description, position)
    VALUES (${slugify(name)}, ${name}, ${description},
      (SELECT coalesce(max(position), 0) + 1 FROM sections))
    ON CONFLICT (slug) DO NOTHING RETURNING id`
  return rows.length > 0
}

export const listTopics = (sql: Sql, sectionId: string, page: number) => sql<TopicSummary[]>`
  SELECT t.id, t.title, u.username AS author, t.created_at, t.last_post_at, t.reply_count
  FROM topics t LEFT JOIN users u ON u.id = t.author_id
  WHERE t.section_id = ${sectionId}
  ORDER BY t.last_post_at DESC, t.id DESC
  LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`

export async function findTopic(sql: Sql, id: string) {
  const [row] = await sql<Topic[]>`
    SELECT t.id, t.title, u.username AS author, t.created_at, t.last_post_at, t.reply_count,
      s.slug AS section_slug, s.name AS section_name
    FROM topics t JOIN sections s ON s.id = t.section_id LEFT JOIN users u ON u.id = t.author_id
    WHERE t.id = ${id}`
  return row ?? null
}

export const listPosts = (sql: Sql, topicId: string, page: number) => sql<Post[]>`
  SELECT p.id, p.body, u.username AS author, p.created_at
  FROM posts p LEFT JOIN users u ON u.id = p.author_id
  WHERE p.topic_id = ${topicId} ORDER BY p.id
  LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`

export const createTopic = (sql: Sql, sectionId: string, authorId: string, title: string, body: string) =>
  sql.begin(async (tx) => {
    const [topic] = await tx<{ id: string; title: string }[]>`
      INSERT INTO topics (section_id, author_id, title)
      VALUES (${sectionId}, ${authorId}, ${title}) RETURNING id, title`
    await tx`INSERT INTO posts (topic_id, author_id, body) VALUES (${topic!.id}, ${authorId}, ${body})`
    return topic!
  })

/** Adds a reply and returns where it landed, or null when the topic is gone. */
export const createReply = (sql: Sql, topicId: string, authorId: string, body: string) =>
  sql.begin(async (tx) => {
    // The update locks the topic, so replies get their ids in page order.
    const [topic] = await tx<{ id: string; title: string; reply_count: number }[]>`
      UPDATE topics SET reply_count = reply_count + 1, last_post_at = now()
      WHERE id = ${topicId} RETURNING id, title, reply_count`
    if (!topic) return null
    const [post] = await tx<{ id: string }[]>`
      INSERT INTO posts (topic_id, author_id, body) VALUES (${topicId}, ${authorId}, ${body}) RETURNING id`
    return { topic, postId: post!.id, page: pageCount(topic.reply_count + 1) }
  })
