import type { Forum } from '../core/forum.ts'
import type { Who } from '../web/context.tsx'
import * as q from './queries.ts'

/** Who is asking: a request, or a member who wrote by email. */
type C = { var: { who: Who } }

/**
 * Finds sections, topics and posts as the person asking may see them. What they may not
 * see is null, and the page answers "not found", so names don't leak.
 */
export const readerOf = (c: C, sectionId: string): q.Reader => ({ id: c.var.who.user?.id ?? null, moderator: !!c.var.who.user && c.var.who.can('moderate', sectionId) })
export const mayReply = (topic: q.Topic, reader: q.Reader) => reader.moderator || (topic.state === 'shown' && !topic.locked)
const readable = (reader: q.Reader, x: { state: q.State; authorId: string | null }) =>
  x.state === 'shown' || reader.moderator || (x.state === 'waiting' && reader.id !== null && x.authorId === reader.id)

export async function visibleSection(forum: Forum, c: C, by: Parameters<typeof q.findSection>[1]) {
  const section = await q.findSection(forum.sql, by)
  return section && c.var.who.can('section.view', section.id) ? section : null
}
export const visibleSections = async (forum: Forum, c: C) =>
  (await q.listSections(forum.sql)).filter((s) => c.var.who.can('section.view', s.id))

export async function visibleTopic(forum: Forum, c: C, id: string) {
  const topic = await q.findTopic(forum.sql, id)
  const section = topic && (await visibleSection(forum, c, { id: topic.sectionId }))
  if (!section) return null
  const reader = readerOf(c, section.id)
  return readable(reader, topic) ? { topic, section, reader } : null
}
export type Found = NonNullable<Awaited<ReturnType<typeof visibleTopic>>>

export async function visiblePost(forum: Forum, c: C, id: string) {
  const post = await q.findPost(forum.sql, id)
  const found = post && (await visibleTopic(forum, c, post.topicId))
  return found && readable(found.reader, post) ? { ...found, post } : null
}
