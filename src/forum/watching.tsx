import { t } from '../core/i18n.ts'
import type { Db } from '../db/client.ts'
import { findMember } from '../members/queries.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Icon } from '../web/icons.tsx'
import { Author } from '../web/parts.tsx'
import { visibleSection, visibleTopic } from './access.ts'
import * as q from './queries.ts'
import { setFollow } from './reading.ts'
import { findTag, tagPath } from './tags.ts'

// Following a section, a tag or a member means hearing about new topics there. Following one topic is in reading.ts.

export type Watched = 'section' | 'tag' | 'member'
const columns = { section: 'section_id', tag: 'tag_id', member: 'member_id' } as const

export const watches = async (db: Db, userId: string | undefined, kind: Watched, id: string) =>
  !!userId && (await db`SELECT 1 FROM watches WHERE user_id = ${userId} AND ${db(columns[kind])} = ${id}`).length > 0
export const setWatch = (db: Db, userId: string, kind: Watched, id: string, on: boolean) => (on
  ? db`INSERT INTO watches (user_id, ${db(columns[kind])}) VALUES (${userId}, ${id}) ON CONFLICT DO NOTHING`
  : db`DELETE FROM watches WHERE user_id = ${userId} AND ${db(columns[kind])} = ${id}`)

/** What makes w, a row of watches, be about topic t. A section covers the sections inside it. */
export const isAbout = (db: Db) => db`(w.section_id = t.section_id OR w.section_id = (SELECT parent_id FROM sections WHERE id = t.section_id)
  OR w.member_id = t.author_id OR w.tag_id IN (SELECT tag_id FROM topic_tags WHERE topic_id = t.id))`
export const watchersOf = async (db: Db, topicId: string) => (await db<{ id: string }[]>`
  SELECT DISTINCT w.user_id AS id FROM topics t JOIN watches w ON ${isAbout(db)} WHERE t.id = ${topicId}`).map((x) => x.id)

export const WatchButton = ({ kind, id, on, title }: { kind: Watched; id: string; on: boolean; title?: string }) => (
  <form method="post" action={`/follow/${kind}/${id}`}>
    <button class="button quiet" name="follow" value={on ? 'no' : 'yes'} title={on ? undefined : title}><Icon name="bell" />{on ? t('Stop following') : t('Follow')}</button>
  </form>
)

export function watchingRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  /** The page of what someone wants to follow, or null when they may not see it. */
  async function pathOf(c: C, kind: string, id: string): Promise<string | null> {
    if (kind === 'section') {
      const section = await visibleSection(forum, c, { id })
      return section && `/s/${section.slug}`
    }
    if (kind === 'tag') {
      const tag = await findTag(sql, { id })
      return tag && (await q.countTagged(sql, tag.id, web.viewable(c))) ? tagPath(tag) : null
    }
    const member = kind === 'member' && id !== c.var.who.user?.id ? await findMember(sql, { id }) : null
    return member && `/u/${encodeURIComponent(member.username)}`
  }

  app.post(`/follow/:kind{section|tag|member}/:id${ID}`, async (c) => {
    const { user } = c.var.who
    if (!user) return web.notFound(c)
    const kind = c.req.param('kind') as Watched
    const id = c.req.param('id')
    const f = await web.form(c)
    const on = f.get('follow') === 'yes'
    const path = await pathOf(c, kind, id)
    // Stopping always works, also when the place can't be seen any more.
    if (!path && on) return web.notFound(c)
    await setWatch(sql, user.id, kind, id, on)
    return c.redirect(f.get('back') === 'following' || !path ? '/following' : path, 303)
  })

  app.get('/following', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const visible = web.viewable(c)
    const [list, topics] = await Promise.all([
      sql<{ kind: Watched; id: string; name: string; slug: string }[]>`
        SELECT CASE WHEN s.id IS NOT NULL THEN 'section' WHEN g.id IS NOT NULL THEN 'tag' ELSE 'member' END AS kind,
          coalesce(s.id, g.id, m.id) AS id, coalesce(s.name, g.name, m.username) AS name, coalesce(s.slug, g.slug, '') AS slug
        FROM watches w LEFT JOIN sections s ON s.id = w.section_id LEFT JOIN tags g ON g.id = w.tag_id LEFT JOIN users m ON m.id = w.member_id
        WHERE w.user_id = ${user.id} AND (s.id IS NULL OR s.id = ANY (${visible}::bigint[]))
          AND (g.id IS NULL OR EXISTS (SELECT 1 FROM topic_tags x JOIN topics t ON t.id = x.topic_id WHERE x.tag_id = g.id AND t.state = 'shown' AND t.section_id = ANY (${visible}::bigint[])))
        ORDER BY lower(coalesce(s.name, g.name, m.username))`,
      sql<{ id: string; title: string }[]>`SELECT t.id, t.title FROM follows f JOIN topics t ON t.id = f.topic_id
        WHERE f.user_id = ${user.id} AND t.state = 'shown' AND t.section_id = ANY (${visible}::bigint[]) ORDER BY t.last_post_at DESC LIMIT 200`,
    ])
    const Row = ({ action, link }: { action: string; link: unknown }) => (
      <li><div>{link as string}</div><form method="post" action={action}>
        <input type="hidden" name="back" value="following" /><button class="link" name="follow" value="no">{t('Stop following')}</button>
      </form></li>
    )
    const group = (title: string, kind: Watched) => {
      const rows = list.filter((x) => x.kind === kind)
      return rows.length > 0 && (
        <><h2>{title}</h2><ul class="list">{rows.map((x) => <Row action={`/follow/${kind}/${x.id}`} link={kind === 'member' ? <Author name={x.name} />
          : <a href={kind === 'section' ? `/s/${x.slug}` : tagPath(x)}>{x.name}</a>} />)}</ul></>
      )
    }
    return web.page(c, t('What you follow'), (
      <>
        <h1>{t('What you follow')}</h1>
        <p class="meta">{t('You hear about new topics in the sections, with the tags and by the members you follow, and about replies in the topics.')} <a href="/account">{t('Choose what you also get on your phone or by email')}</a></p>
        {!list.length && !topics.length && <div class="empty-note"><Icon name="bell" /><p>{t('Nothing yet. Press Follow on a section, a tag, a member or a topic.')}</p></div>}
        {group(t('Sections'), 'section')}
        {group(t('Tags'), 'tag')}
        {group(t('Members'), 'member')}
        {topics.length > 0 && <><h2>{t('Topics')}</h2><ul class="list">{topics.map((x) => <Row action={`/t/${x.id}/follow`} link={<a href={q.topicPath(x)}>{x.title}</a>} />)}</ul></>}
      </>
    ))
  })

  app.post(`/t/:id${ID}/follow`, async (c) => {
    const { user } = c.var.who
    const found = user && (await visibleTopic(forum, c, c.req.param('id')))
    if (!user || !found) return web.notFound(c)
    const f = await web.form(c)
    await setFollow(sql, user.id, found.topic.id, f.get('follow') === 'yes')
    return c.redirect(f.get('back') === 'following' ? '/following' : q.topicPath(found.topic), 303)
  })
}
