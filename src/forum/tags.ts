import { t } from '../core/i18n.ts'
import type { Db } from '../db/client.ts'

export const MAX_TAGS = 5
export const MAX_TAG = 30
export type Tag = { id: string; slug: string; name: string }
export type CountedTag = Tag & { topics: number }

/** Names that only differ in capitals, accents or signs between words are the same tag. */
export const tagSlug = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase()
  .replaceAll('+', ' plus ').replaceAll('#', ' sharp ').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
export const tagPath = (tag: { slug: string }) => `/tags/${encodeURIComponent(tag.slug)}`

/** Reads tags with commas between them. A problem says what is wrong. */
export function readTags(text: string): { names: string[]; problem?: string } {
  const names = new Map<string, string>()
  for (const part of text.split(/[,\n]/)) {
    const name = part.replace(/\s+/g, ' ').trim().replace(/^#\s*/, '')
    const slug = tagSlug(name)
    if (!name) continue
    if (!slug || name.length > MAX_TAG) return { names: [], problem: t('A tag needs a letter or number, and is at most {n} characters long: {name}', { n: MAX_TAG, name }) }
    if (!names.has(slug)) names.set(slug, name)
  }
  if (names.size > MAX_TAGS) return { names: [], problem: t('A topic can have at most {n} tags.', { n: MAX_TAGS }) }
  return { names: [...names.values()] }
}

export const unknownTags = async (db: Db, names: string[]) => {
  const known = new Set((await db<{ slug: string }[]>`SELECT slug FROM tags WHERE slug = ANY (${names.map(tagSlug)})`).map((x) => x.slug))
  return names.filter((x) => !known.has(tagSlug(x)))
}

/** Gives a topic exactly these tags, in this order, and makes those that are new. */
export async function setTags(db: Db, topicId: string, names: string[]) {
  const slugs = names.map(tagSlug)
  if (names.length) await db`INSERT INTO tags (slug, name) SELECT * FROM unnest(${slugs}::text[], ${names}::text[]) ON CONFLICT (slug) DO NOTHING`
  await db`DELETE FROM topic_tags WHERE topic_id = ${topicId} AND tag_id NOT IN (SELECT id FROM tags WHERE slug = ANY (${slugs}))`
  if (names.length) await db`INSERT INTO topic_tags (topic_id, tag_id, position)
    SELECT ${topicId}, t.id, x.at FROM unnest(${slugs}::text[]) WITH ORDINALITY x (slug, at) JOIN tags t ON t.slug = x.slug
    ON CONFLICT (topic_id, tag_id) DO UPDATE SET position = excluded.position`
}

export async function tagsOf(db: Db, topicIds: string[]): Promise<Map<string, Tag[]>> {
  const rows = !topicIds.length ? [] : await db<(Tag & { topicId: string })[]>`
    SELECT x.topic_id AS "topicId", t.id, t.slug, t.name FROM topic_tags x JOIN tags t ON t.id = x.tag_id
    WHERE x.topic_id = ANY (${topicIds}::bigint[]) ORDER BY x.topic_id, x.position`
  const all = new Map<string, Tag[]>()
  for (const { topicId, ...tag } of rows) all.set(topicId, [...(all.get(topicId) ?? []), tag])
  return all
}

/** Tags in use, most used first. Only what is shown in these sections counts, so a hidden section's tags don't show. */
export const listTags = (db: Db, sections: string[], { like, limit = 500 }: { like?: string; limit?: number } = {}) => db<CountedTag[]>`
  SELECT t.id, t.slug, t.name, count(*)::int AS topics
  FROM tags t JOIN topic_tags x ON x.tag_id = t.id JOIN topics p ON p.id = x.topic_id
  WHERE p.state = 'shown' AND p.section_id = ANY (${sections}::bigint[]) ${like ? db`AND (strpos(t.slug, ${like}) = 1 OR strpos(t.slug, ${`-${like}`}) > 0)` : db``}
  GROUP BY t.id ORDER BY topics DESC, t.slug LIMIT ${limit}`

/** Every tag, also those nothing uses, for the admin. */
export const allTags = (db: Db) => db<CountedTag[]>`
  SELECT t.id, t.slug, t.name, count(x.topic_id)::int AS topics FROM tags t LEFT JOIN topic_tags x ON x.tag_id = t.id GROUP BY t.id ORDER BY t.slug`
export const findTag = async (db: Db, by: { slug: string } | { id: string }) => (await db<Tag[]>`
  SELECT id, slug, name FROM tags WHERE ${'slug' in by ? db`slug = ${by.slug}` : db`id = ${by.id}`}`)[0] ?? null

/** Renames a tag. With the name of another one, the two become one. */
export async function renameTag(db: Db, tag: Tag, name: string) {
  const slug = tagSlug(name)
  const other = await findTag(db, { slug })
  if (!other || other.id === tag.id) return void (await db`UPDATE tags SET name = ${name}, slug = ${slug} WHERE id = ${tag.id}`)
  await db`INSERT INTO topic_tags (topic_id, tag_id, position) SELECT topic_id, ${other.id}, position FROM topic_tags WHERE tag_id = ${tag.id} ON CONFLICT DO NOTHING`
  await db`INSERT INTO watches (user_id, tag_id) SELECT user_id, ${other.id} FROM watches WHERE tag_id = ${tag.id} ON CONFLICT DO NOTHING`
  await db`DELETE FROM tags WHERE id = ${tag.id}`
}
export const removeTag = (db: Db, id: string) => db`DELETE FROM tags WHERE id = ${id}`
/** Tags nobody uses any more. */
export const cleanTags = (db: Db) => db`DELETE FROM tags t WHERE created_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM topic_tags WHERE tag_id = t.id)`
