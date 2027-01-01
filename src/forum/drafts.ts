import type { Db } from '../db/client.ts'

/** Where a text is being written: a new topic in a section, or a reply in a topic. */
export type Place = { sectionId: string; topicId?: undefined } | { topicId: string; sectionId?: undefined }
export type Draft = { title: string; tags: string; body: string; updatedAt: Date }

const at = (db: Db, p: Place) => (p.topicId ? db`topic_id = ${p.topicId}` : db`section_id = ${p.sectionId!}`)

export async function findDraft(db: Db, userId: string, place: Place): Promise<Draft | null> {
  const [row] = await db<Draft[]>`SELECT title, tags, body, updated_at AS "updatedAt" FROM drafts WHERE user_id = ${userId} AND ${at(db, place)}`
  return row ?? null
}

/** Saves a draft. An empty one is removed. */
export async function saveDraft(db: Db, userId: string, place: Place, { title, tags = '', body }: { title: string; tags?: string; body: string }) {
  if (!title && !tags && !body) return void (await dropDraft(db, userId, place))
  await db`INSERT INTO drafts (user_id, section_id, topic_id, title, tags, body)
    VALUES (${userId}, ${place.sectionId ?? null}, ${place.topicId ?? null}, ${title}, ${tags}, ${body})
    ON CONFLICT (user_id, section_id, topic_id) DO UPDATE SET title = excluded.title, tags = excluded.tags, body = excluded.body, updated_at = now()`
}
export const dropDraft = (db: Db, userId: string, place: Place) => db`DELETE FROM drafts WHERE user_id = ${userId} AND ${at(db, place)}`

export type ListedDraft = Draft & { topicId: string | null; topic: string | null; sectionId: string; section: string; slug: string }
export const listDrafts = (db: Db, userId: string, sections: string[]) => db<ListedDraft[]>`
  SELECT d.title, d.tags, d.body, d.updated_at AS "updatedAt", t.id AS "topicId", t.title AS topic, s.id AS "sectionId", s.name AS section, s.slug
  FROM drafts d LEFT JOIN topics t ON t.id = d.topic_id JOIN sections s ON s.id = coalesce(d.section_id, t.section_id)
  WHERE d.user_id = ${userId} AND s.id = ANY (${sections}::bigint[]) AND (t.id IS NULL OR t.state <> 'hidden')
  ORDER BY d.updated_at DESC`
