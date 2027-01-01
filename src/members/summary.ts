import type { Forum } from '../core/forum.ts'
import { inLanguage, t, tn } from '../core/i18n.ts'
import { mailReady } from '../core/mail.ts'
import { excerpt } from '../core/markdown.ts'
import { topicPath } from '../forum/queries.ts'
import { isUnread } from '../forum/reading.ts'
import { countNew } from '../messages/queries.ts'
import { countNotices, unsubscribeToken } from './notices.ts'

const MOST = 8

/** The "summaries" job, every hour. Members who asked for it get an email with the busiest topics they haven't read. */
export async function sendSummaries(forum: Forum) {
  const { sql, settings } = forum
  if (!mailReady(settings.all)) return
  for (;;) {
    // An hour less, so it doesn't move an hour each day. Marked first, so one that fails isn't sent over and over.
    const due = await sql<{ id: string; email: string; since: Date }[]>`
      UPDATE users u SET summary_at = now() FROM (
        SELECT id, summary_at FROM users WHERE summary <> 'none' AND email_confirmed_at IS NOT NULL
          AND summary_at < now() - CASE summary WHEN 'daily' THEN interval '23 hours' ELSE interval '167 hours' END LIMIT 100 FOR UPDATE SKIP LOCKED) old
      WHERE u.id = old.id RETURNING u.id, u.email, old.summary_at AS since`
    if (!due.length) return
    for (const member of due) await summary(forum, member).catch((err) => forum.report('summaries', err))
  }
}

async function summary(forum: Forum, { id, email, since }: { id: string; email: string; since: Date }) {
  const { sql, permissions, config: { origin }, settings: { all: { name } } } = forum
  const who = await forum.whoIs(id)
  if (!who) return
  const sections = permissions.sections.filter((s) => who.can('section.view', s) && permissions.isAmong(s, who.user!.groups))
  const topics = await sql<{ id: string; title: string; section: string; fresh: number; isNew: boolean; body: string; total: number }[]>`
    SELECT t.id, t.title, s.name AS section, t.created_at > ${since} AS "isNew", p.body, count(*) OVER ()::int AS total,
      (SELECT count(*)::int FROM posts WHERE topic_id = t.id AND number > 1 AND state = 'shown' AND created_at > ${since}) AS fresh
    FROM topics t JOIN sections s ON s.id = t.section_id JOIN posts p ON p.topic_id = t.id AND p.number = 1
    WHERE t.section_id = ANY (${sections}::bigint[]) AND t.last_post_at > ${since} AND ${isUnread(sql, id)}
    ORDER BY fresh DESC, t.last_post_at DESC LIMIT ${MOST}`
  if (!topics.length) return
  const [notices, messages] = await Promise.all([countNotices(sql, id, sections), countNew(sql, id)])
  const more = topics[0]!.total - topics.length
  const stop = `${origin}/unsubscribe/${unsubscribeToken(forum.vault, { user: id, topic: null, summary: true })}`
  await inLanguage(who.user!.language, () => forum.mail({
    to: email, subject: t('What’s new on {name}', { name }), unsubscribe: stop,
    text: [
      t('This is what you haven’t read yet on {name}.', { name }),
      ...topics.map((x) => [
        x.title, `${x.section} · ${x.isNew ? `${t('New topic')}, ` : ''}${tn('{n} new reply', '{n} new replies', x.fresh)}`,
        ...(x.isNew ? [excerpt(x.body, 160)] : []), origin + topicPath(x),
      ].filter(Boolean).join('\n')),
      ...(more > 0 ? [tn('And {n} more topic: {url}', 'And {n} more topics: {url}', more, { url: `${origin}/unread` })] : []),
      ...(notices ? [tn('You have {n} notification: {url}', 'You have {n} notifications: {url}', notices, { url: `${origin}/notifications` })] : []),
      ...(messages ? [tn('You have {n} conversation with something new: {url}', 'You have {n} conversations with something new: {url}', messages, { url: `${origin}/messages` })] : []),
      '—', t('You asked for this summary. Stop it: {url}', { url: stop }),
    ].join('\n\n'),
  }))
}
