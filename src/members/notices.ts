import type { Forum } from '../core/forum.ts'
import { inLanguage, t } from '../core/i18n.ts'
import { mailReady } from '../core/mail.ts'
import { addressed } from '../core/markdown.ts'
import { withoutSpoilers } from '../core/spoiler.ts'
import type { Db } from '../db/client.ts'
import { othersIn, findConversation, toMail } from '../messages/queries.ts'
import { ignoredBy } from './ignores.ts'
import { cutLine, replyAddress } from './mail-in.ts'
import { postPath, type Post, type Topic } from '../forum/queries.ts'
import { isAbout, watchersOf } from '../forum/watching.tsx'

export type Kind = 'reply' | 'topic' | 'mention' | 'quote' | 'approved' | 'extension' | 'group'
export type Notice = {
  id: string; kind: Kind; actor: string | null; replies: number; createdAt: Date; seen: boolean
  topicId: string | null; title: string | null; number: number | null; text: string | null; path: string | null
}

const columns = (db: Db) => db`n.id, n.kind, a.username AS actor, n.replies, n.created_at AS "createdAt", n.seen_at IS NOT NULL AS seen,
  t.id AS "topicId", t.title, p.number, n.text, n.path`
/** What a member may still see. A topic can have been hidden or moved since. */
const visible = (db: Db, sections: string[]) => db`(n.topic_id IS NULL OR (t.state = 'shown' AND p.state = 'shown' AND t.section_id = ANY (${sections}::bigint[])))`
const joined = (db: Db) => db`notifications n LEFT JOIN topics t ON t.id = n.topic_id LEFT JOIN posts p ON p.id = n.post_id LEFT JOIN users a ON a.id = n.actor_id`

export const listNotices = (db: Db, userId: string, sections: string[]) => db<Notice[]>`
  SELECT ${columns(db)} FROM ${joined(db)} WHERE n.user_id = ${userId} AND ${visible(db, sections)} ORDER BY n.id DESC LIMIT 50`
export const countNotices = async (db: Db, userId: string, sections: string[]) => (await db<{ n: number }[]>`
  SELECT count(*)::int AS n FROM ${joined(db)} WHERE n.user_id = ${userId} AND n.seen_at IS NULL AND ${visible(db, sections)}`)[0]!.n
export const markNotices = (db: Db, userId: string, id?: string) => db`
  UPDATE notifications SET seen_at = now() WHERE user_id = ${userId} AND seen_at IS NULL ${id ? db`AND id = ${id}` : db``}`
export const findNotice = async (db: Db, userId: string, id: string, sections: string[]) => (await db<Notice[]>`
  SELECT ${columns(db)} FROM ${joined(db)} WHERE n.user_id = ${userId} AND n.id = ${id} AND ${visible(db, sections)}`)[0] ?? null

export const noticePath = (n: Notice) => (n.topicId && n.title !== null ? postPath({ id: n.topicId, title: n.title }, n.number ?? 1) : n.path ?? '/')
export function noticeText(n: Notice): string {
  const values = { name: n.actor ?? t('Someone'), title: n.title ?? '', n: n.replies }
  switch (n.kind) {
    case 'mention': return t('{name} mentioned you in “{title}”', values)
    case 'quote': return t('{name} quoted you in “{title}”', values)
    case 'approved': return n.number === 1 ? t('Your topic “{title}” was approved', values) : t('Your reply in “{title}” was approved', values)
    case 'extension': return n.text ?? ''
    case 'group': return t('You are now in the group “{name}”. Thank you for being here!', { name: n.text ?? '' })
    case 'topic': return t('{name} started “{title}”', values)
    case 'reply': return n.replies === 1 ? t('{name} replied in “{title}”', values) : t('{n} new replies in “{title}”', values)
  }
}

/** Long enough to read a topic that is open, so people aren't mailed about what they see. */
const MAIL_AFTER = 2 * 60_000
/** For notifications in browsers. An open page has shown it by then. */
const PUSH_AFTER = 8_000

/** Tells members about what others wrote, in the forum and by email. */
export class Notices {
  constructor(private forum: Forum) {}

  /** Which of these members may see a section. */
  async #allowed(userIds: string[], sectionId: string): Promise<Set<string>> {
    const { sql, permissions } = this.forum
    const rows = await sql<{ id: string; groups: string[] }[]>`
      SELECT id, ARRAY(SELECT group_id FROM user_groups WHERE user_id = u.id) AS groups FROM users u
      WHERE id = ANY (${userIds}::bigint[]) AND email_confirmed_at IS NOT NULL`
    return new Set(rows.filter((r) => permissions.can(permissions.groupsOf(r.groups), 'section.view', sectionId)).map((r) => r.id))
  }

  /** before is the text an edit replaced. Then only members it didn't mention yet are told. */
  async written(topic: Topic, post: Post, before?: string) {
    const { sql } = this.forum
    const now = addressed(post.body)
    const old = before === undefined ? { names: [], quoted: [] } : addressed(before)
    const fresh = (list: string[], had: string[]) => list.filter((x) => !had.includes(x)).slice(0, 20)
    const kinds = new Map<string, Kind>()
    if (before === undefined && post.number === 1) for (const id of await watchersOf(sql, topic.id)) kinds.set(id, 'topic')
    if (before === undefined && post.number > 1) {
      for (const { id } of await sql<{ id: string }[]>`SELECT user_id AS id FROM follows WHERE topic_id = ${topic.id}`) kinds.set(id, 'reply')
    }
    const names = fresh(now.names, old.names)
    if (names.length) for (const { id } of await sql<{ id: string }[]>`SELECT id FROM users WHERE lower(username) = ANY (${names})
      UNION SELECT user_id FROM old_usernames WHERE username = ANY (${names})`) kinds.set(id, 'mention')
    const quoted = fresh(now.quoted, old.quoted)
    // Only posts in this topic, so a made-up quote of something elsewhere tells nobody.
    if (quoted.length) for (const { id } of await sql<{ id: string }[]>`
      SELECT DISTINCT author_id AS id FROM posts WHERE id = ANY (${quoted}::bigint[]) AND topic_id = ${topic.id} AND author_id IS NOT NULL`) kinds.set(id, 'quote')
    if (post.authorId) for (const id of [post.authorId, ...(await ignoredBy(sql, post.authorId))]) kinds.delete(id)
    if (!kinds.size) return
    const allowed = await this.#allowed([...kinds.keys()], topic.sectionId)
    for (const kind of ['reply', 'topic', 'mention', 'quote'] as const) await this.#add(kind, [...kinds].filter(([id, k]) => k === kind && allowed.has(id)).map(([id]) => id), topic, post)
  }

  approved = (topic: Topic, post: Post) => (post.authorId ? this.#add('approved', [post.authorId], topic, post) : undefined)

  async #add(kind: Kind, userIds: string[], topic: Topic, post: Post) {
    if (!userIds.length) return
    const { sql, jobs, settings } = this.forum
    const added = await sql<{ id: string; userId: string; replies: number }[]>`
      INSERT INTO notifications (user_id, kind, actor_id, topic_id, post_id)
      SELECT id, ${kind}, ${post.authorId}, ${topic.id}, ${post.id} FROM unnest(${userIds}::bigint[]) AS id
      ON CONFLICT (user_id, topic_id) WHERE kind = 'reply' AND seen_at IS NULL DO UPDATE SET replies = notifications.replies + 1
      RETURNING id, user_id AS "userId", replies`
    // One message per topic until the member has been there again.
    const first = added.filter((r) => r.replies === 1)
    const ids = first.map((r) => r.id)
    this.forum.live.members(added.map((r) => r.userId))
    await this.#pushLater(first)
    if (ids.length && mailReady(settings.all)) await jobs.add(sql, 'notices', { ids }, new Date(Date.now() + MAIL_AFTER))
  }

  /** Shows notifications that were just made on open pages, and sends them to browsers that aren't open. */
  async added(rows: Iterable<{ id?: string; userId?: string }>) {
    const list = [...rows] as { id: string; userId: string }[]
    this.forum.live.members(list.map((x) => x.userId))
    await this.#pushLater(list)
  }
  async #pushLater(list: { id: string; userId: string }[]) {
    const { sql, jobs } = this.forum
    if (!list.length) return
    const ids = await sql<{ id: string }[]>`SELECT id FROM notifications n WHERE id = ANY (${list.map((x) => x.id)}::bigint[]) AND EXISTS (SELECT 1 FROM push_devices WHERE user_id = n.user_id)`
    for (const { id } of ids) await jobs.add(sql, 'push', { id }, new Date(Date.now() + PUSH_AFTER))
  }
  /** The "push" job. */
  async push({ id }: { id: string }) {
    const { sql, permissions, devices } = this.forum
    const [row] = await sql<{ userId: string }[]>`SELECT user_id AS "userId" FROM notifications WHERE id = ${id} AND seen_at IS NULL`
    const who = row && (await this.forum.whoIs(row.userId))
    const n = who && (await findNotice(sql, row!.userId, id, permissions.sections.filter((s) => who.can('section.view', s))))
    if (!n) return
    const title = inLanguage(who!.user!.language, () => noticeText(n))
    await devices.tell(row!.userId, { title, path: `/notifications/${n.id}`, tag: n.topicId ? `topic-${n.topicId}` : undefined })
  }
  /** The "message-push" job. Like the email, it doesn't say what was written. */
  async pushMessage({ conversationId, userId, authorId, number }: { conversationId: string; userId: string; authorId: string; number: number }) {
    const { sql, devices } = this.forum
    const conversation = await findConversation(sql, conversationId, userId)
    if (!conversation || conversation.readNumber >= number) return
    const author = conversation.others.find((x) => x.id === authorId)?.username
    const who = await this.forum.whoIs(userId)
    const title = inLanguage(who?.user?.language, () => t('{name} sent you a private message', { name: author ?? t('Someone') }))
    await devices.tell(userId, { title, path: `/messages/${conversationId}`, tag: `conversation-${conversationId}` })
  }

  /** Someone wrote in a conversation. */
  async messaged(conversationId: string, authorId: string, number: number) {
    const { sql, jobs, settings } = this.forum
    const others = await othersIn(sql, conversationId, authorId)
    this.forum.live.members([authorId, ...others.map((x) => x.userId)])
    for (const { userId, pushes } of others) if (pushes) await jobs.add(sql, 'message-push', { conversationId, userId, authorId, number }, new Date(Date.now() + PUSH_AFTER))
    if (!mailReady(settings.all)) return
    for (const { userId } of await toMail(sql, conversationId, authorId)) await jobs.add(sql, 'message-mail', { conversationId, userId, authorId, number }, new Date(Date.now() + MAIL_AFTER))
  }
  /** The "message-mail" job. The email doesn't say what was written, because that is private. */
  async mailMessage({ conversationId, userId, authorId, number }: { conversationId: string; userId: string; authorId: string; number: number }) {
    const { sql, settings, config, vault } = this.forum
    const conversation = await findConversation(sql, conversationId, userId)
    if (!conversation || conversation.readNumber >= number) return
    const [to] = await sql<{ email: string; language: string | null; author: string | null }[]>`
      SELECT email, language, (SELECT username FROM users WHERE id = ${authorId}) AS author FROM users WHERE id = ${userId} AND email_about <> 'none'`
    if (!to) return
    const { name } = settings.all
    await inLanguage(to.language, () => {
      const text = t('{name} sent you a private message', { name: to.author ?? t('Someone') })
      const stop = `${config.origin}/unsubscribe/${unsubscribeToken(vault, { user: userId, topic: null })}`
      return this.forum.mail({
        to: to.email, subject: `[${name}] ${text}`,
        text: [`${text}.`, t('Read it on {name}: {url}', { name, url: `${config.origin}/messages/${conversationId}` }), '—', t('Stop these messages: {url}', { url: stop })].join('\n\n'),
        unsubscribe: stop,
      })
    })
  }

  /** The "notices" job. Each message becomes a job of its own, so one bad address doesn't send the others twice. */
  async mail({ ids }: { ids: string[] }) {
    const { sql, settings, config, vault } = this.forum
    const rows = await sql<(Notice & { userId: string; email: string; language: string | null; about: string; sectionId: string; body: string; watch: string | null })[]>`
      SELECT ${columns(sql)}, n.user_id AS "userId", u.email, u.language, u.email_about AS about, t.section_id AS "sectionId", p.body,
        CASE WHEN n.kind = 'topic' THEN (SELECT w.id FROM watches w WHERE w.user_id = n.user_id AND ${isAbout(sql)} ORDER BY w.id LIMIT 1) END AS watch
      FROM ${joined(sql)} JOIN users u ON u.id = n.user_id
      WHERE n.id = ANY (${ids}::bigint[]) AND n.seen_at IS NULL AND u.email_about <> 'none' AND t.state = 'shown' AND p.state = 'shown'`
    if (!rows.length) return
    const allowed = await this.#allowed(rows.map((r) => r.userId), rows[0]!.sectionId)
    const { name } = settings.all
    for (const n of rows) {
      if (!allowed.has(n.userId) || (n.about === 'mentions' && (n.kind === 'reply' || n.kind === 'topic'))) continue
      await inLanguage(n.language, () => {
        const stop = `${config.origin}/unsubscribe/${unsubscribeToken(vault, { user: n.userId, topic: n.kind === 'reply' ? n.topicId : null, watch: n.watch ?? undefined })}`
        const body = withoutSpoilers(n.body, `(${t('Hidden text')})`)
        const start = body.length > 1500 ? `${body.slice(0, 1500)}…` : body
        const text = start.replaceAll('](/', `](${config.origin}/`)
        const replyTo = n.topicId && n.kind !== 'approved' ? replyAddress(this.forum, n.userId, n.topicId) : undefined
        return this.forum.mail({
          to: n.email, replyTo,
          subject: `[${name}] ${noticeText(n)}`.replace(/\s+/g, ' '),
          text: [
            ...(replyTo ? [cutLine()] : []), `${noticeText(n)}:`, ...(n.kind === 'approved' ? [] : [text]), t('Read it on {name}: {url}', { name, url: config.origin + noticePath(n) }),
            ...(replyTo ? [t('You can also answer this email. Everyone in the topic sees what you write.')] : []), '—', n.kind === 'reply' ? t('You get this because you follow the topic. Stop: {url}', { url: stop })
              : n.watch ? t('You get this because you follow the section, the tag or the member. Stop: {url}', { url: stop }) : t('Stop these messages: {url}', { url: stop }),
          ].join('\n\n'),
          unsubscribe: stop,
        })
      })
    }
  }
}

/** watch is the id of a section, tag or member someone follows, in watches. */
type Stop = { user: string; topic: string | null; summary?: boolean; watch?: string }
/** A link that works without signing in, and only for stopping messages. */
export const unsubscribeToken = (vault: Forum['vault'], stop: Stop) => Buffer.from(vault.seal(JSON.stringify(stop)), 'base64').toString('base64url')
export function readUnsubscribe(vault: Forum['vault'], token: string): Stop | null {
  try {
    const { user, topic, summary, watch } = JSON.parse(vault.open(Buffer.from(token, 'base64url').toString('base64')))
    return typeof user === 'string' ? { user, topic, summary, watch } : null
  } catch {
    return null
  }
}
export const unsubscribe = (db: Db, { user, topic, summary, watch }: Stop) => (watch ? db`DELETE FROM watches WHERE user_id = ${user} AND id = ${watch}` : summary ? db`UPDATE users SET summary = 'none' WHERE id = ${user}` : topic
  ? db`DELETE FROM follows WHERE user_id = ${user} AND topic_id = ${topic}`
  : db`UPDATE users SET email_about = 'none', summary = 'none' WHERE id = ${user}`)
