import { html } from 'hono/html'
import { t, tn } from '../core/i18n.ts'
import { findMember } from '../members/queries.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Author, Time } from '../web/parts.tsx'
import { visibleSections, visibleTopic } from './access.ts'
import * as q from './queries.ts'
import { firstUnread, listUnread, markAllRead } from './reading.ts'
import { renderBodies } from './render.ts'
import { search, toQuery } from './search.ts'

/** Finding things: search, what is unread, and feeds. */
export function findingRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  // Search

  app.get('/search', async (c) => {
    const text = (c.req.query('q') ?? '').slice(0, 200).replaceAll('\0', '')
    const author = (c.req.query('author') ?? '').trim().replace(/^@/, '')
    const place = c.req.query('section') ?? ''
    const newest = c.req.query('order') === 'newest'
    const page = Math.min(web.pageNumber(c), 50)
    const visible = await visibleSections(forum, c)
    const query = toQuery(text)
    const asked = query || author
    if (asked && !web.limits.search.take(c.var.who.user?.id ?? web.address(c))) return web.tooMany(c)
    const member = author ? await findMember(sql, { username: author }) : null
    const sections = visible.filter((s) => !place || s.id === place || s.parentId === place).map((s) => s.id)
    const found = asked && (!author || member) ? await search(sql, { query, sections, authorId: member?.id, newest, page }) : { results: [], more: false }
    const pageLink = (n: number) => `/search?${new URLSearchParams({ q: text, author, section: place, order: newest ? 'newest' : 'best', page: String(n) })}`
    const marked = (s: string) => s.split(/[\u0002\u0003]/).map((part, i) => (i % 2 ? <mark>{part}</mark> : part))
    return web.page(c, text ? t('Search: {text}', { text }) : t('Search'), (
      <>
        <h1>{t('Search')}</h1>
        <form method="get" class="search" role="search">
          <div><label for="q">{t('Words')}</label><input id="q" name="q" type="search" value={text} maxlength={200} /></div>
          <div><label for="author">{t('Written by')}</label><input id="author" name="author" value={author} maxlength={30} /></div>
          <div><label for="section">{t('In')}</label><select id="section" name="section">
            <option value="">{t('All sections')}</option>
            {visible.map((s) => <option value={s.id} selected={s.id === place}>{s.name}</option>)}
          </select></div>
          <div><label for="order">{t('Order')}</label><select id="order" name="order">
            <option value="best">{t('Best match')}</option><option value="newest" selected={newest}>{t('Newest')}</option>
          </select></div>
          <button class="button">{t('Search')}</button>
        </form>
        <p class="meta">{t('Use "quotes" for words in a row, and -word to leave something out.')}</p>
        {asked && !found.results.length && <p>{t('Nothing found.')}</p>}
        {found.results.length > 0 && (
          <ul class="list">
            {found.results.map((r) => (
              <li>
                <div>
                  <h2><a href={q.postPath({ id: r.topicId, title: r.title }, r.number)}>{r.title}</a></h2>
                  <p>{marked(r.excerpt)}</p>
                </div>
                <p class="meta"><Author name={r.author} /> {t('in')} {r.section}<br /><Time at={r.createdAt} /></p>
              </li>
            ))}
          </ul>
        )}
        {(page > 1 || found.more) && (
          <nav class="pager" aria-label={t('Pages')}>
            {page > 1 && <a rel="prev" href={pageLink(page - 1)}>{t('Previous')}</a>}
            {found.more && page < 50 && <a rel="next" href={pageLink(page + 1)}>{t('Next')}</a>}
          </nav>
        )}
      </>
    ))
  })

  // What you haven't read

  app.get('/unread', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const sections = await visibleSections(forum, c)
    const topics = await listUnread(sql, user.id, sections.map((s) => s.id), 50)
    return web.page(c, t('Unread'), (
      <>
        <div class="heading">
          <h1>{t('Unread')}</h1>
          {topics.length > 0 && <form method="post"><button class="button quiet">{t('Mark everything as read')}</button></form>}
        </div>
        {topics.length ? (
          <ul class="list">
            {topics.map((x) => (
              <li>
                <div>
                  <h2><a href={`/unread/${x.id}`}>{x.title}</a></h2>
                  <p class="meta">{sections.find((s) => s.id === x.sectionId)?.name}</p>
                </div>
                <p class="meta">{tn('{n} reply', '{n} replies', x.replyCount)}<br />{t('Latest')} <Time at={x.lastPostAt} /></p>
              </li>
            ))}
          </ul>
        ) : <p>{t('You have read everything.')}</p>}
      </>
    ))
  })
  app.post('/unread', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    await markAllRead(sql, user.id)
    return c.redirect('/unread', 303)
  })
  /** Goes to the first post that is new to you, or the last one. */
  app.get(`/unread/:id${ID}`, async (c) => {
    const { user } = c.var.who
    const found = await visibleTopic(forum, c, c.req.param('id'))
    if (!found) return web.notFound(c)
    const first = user && (await firstUnread(sql, user.id, found.topic.id, found.reader))
    return c.redirect(q.postPath(found.topic, first ?? (await q.lastNumber(sql, found.topic.id, found.reader))))
  })

  // Feeds. They hold what visitors see, also for members, because feed readers don't sign in.

  const feed = async (c: C, section: q.Section | null) => {
    const { origin } = forum.config
    const guests = forum.permissions.groupsOf(null)
    const open = forum.permissions.sections.filter((id) => (!section || id === section.id) && forum.permissions.can(guests, 'section.view', id))
    if (section && !open.length) return web.notFound(c)
    const topics = await q.findTopics(sql, { sections: open, limit: 30 })
    const posts = await q.firstPosts(sql, topics.map((x) => x.id))
    const bodies = await renderBodies(sql, posts.map((p) => p.body))
    const self = `${origin}${c.req.path}`
    const name = forum.settings.all.name
    const xml = html`<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>${section ? `${section.name} · ${name}` : name}</title>
<id>${self}</id>
<link rel="self" href="${self}"/>
<link href="${origin}${section ? `/s/${section.slug}` : '/'}"/>
<updated>${(topics[0]?.createdAt ?? new Date(0)).toISOString()}</updated>
${topics.map((x) => {
    const at = posts.findIndex((p) => p.topicId === x.id)
    const post = posts[at]
    return html`<entry>
<title>${x.title}</title>
<id>${origin}/t/${x.id}</id>
<link href="${origin}${q.topicPath(x)}"/>
<published>${x.createdAt.toISOString()}</published>
<updated>${(post?.editedAt ?? x.createdAt).toISOString()}</updated>
<author><name>${x.author ?? t('Deleted member')}</name></author>
<content type="html">${(bodies[at] ?? '').replace(/(href|src)="\//g, `$1="${origin}/`)}</content>
</entry>
`
  })}</feed>
`
    // XML can't hold control characters, not even escaped.
    const text = String(await xml).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    return c.body(text, 200, { 'Content-Type': 'application/atom+xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' })
  }
  app.get('/feed.xml', (c) => feed(c, null))
  app.get('/s/:slug/feed.xml', async (c) => {
    const section = await q.findSection(sql, { slug: c.req.param('slug') })
    return section ? feed(c, section) : web.notFound(c)
  })
}
