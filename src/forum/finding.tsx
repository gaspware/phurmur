import { html } from 'hono/html'
import { t } from '../core/i18n.ts'
import { findMember } from '../members/queries.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Icon } from '../web/icons.tsx'
import { Author, onPage, Pager, Time } from '../web/parts.tsx'
import { visibleSections, visibleTopic } from './access.ts'
import { excerpt } from '../core/markdown.ts'
import { oneLine, openSections, readByAi, robotsText } from './engines.ts'
import { listSaved } from './saved.ts'
import { findTag, listTags, tagPath, tagsOf, tagSlug } from './tags.ts'
import { listStyles, topicList } from './parts.tsx'
import { forumPath } from './front.tsx'
import { listPages } from './pages.ts'
import * as q from './queries.ts'
import { firstUnread, listUnread, markAllRead } from './reading.ts'
import { renderBodies } from './render.ts'
import { search, toQuery } from './search.ts'
import { WatchButton, watches } from './watching.tsx'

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
    const found = asked && (!author || member) ? await search(sql, { query, sections, authorId: member?.id, readerId: c.var.who.user?.id, newest, page }) : { results: [], more: false }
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
            {visible.filter((s) => s.id === place || forum.permissions.isAmong(s.id, c.var.who.user?.groups ?? [])).map((s) => <option value={s.id} selected={s.id === place}>{s.name}</option>)}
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
    // Not what is new in groups someone isn't in.
    const topics = await listUnread(sql, user.id, sections.filter((s) => forum.permissions.isAmong(s.id, user.groups)).map((s) => s.id), 50)
    return web.page(c, t('Unread'), (
      <>
        <div class="heading">
          <h1>{t('Unread')}</h1>
          {topics.length > 0 && <form method="post"><button class="button quiet">{t('Mark everything as read')}</button></form>}
        </div>
        {topics.length ? await topicList(forum, c, { topics, sections, style: listStyles(web, c).topics, toUnread: true })
          : <div class="empty-note"><Icon name="talk" /><p>{t('You have read everything.')}</p></div>}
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

  // What you saved

  app.get('/saved', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const page = web.pageNumber(c)
    const { posts, total } = await listSaved(sql, user.id, web.viewable(c), page)
    if (page > q.pageOf(total) && page > 1) return web.notFound(c)
    return web.page(c, t('Saved posts'), (
      <>
        <h1>{t('Saved posts')}</h1>
        {!posts.length ? <div class="empty-note"><Icon name="save" /><p>{t('Nothing yet. Press Save below a post to find it here later. Nobody else sees what you save.')}</p></div> : (
          <ul class="list">
            {posts.map((p) => (
              <li>
                <div>
                  <h2><a href={q.postPath({ id: p.topicId, title: p.title }, p.number)}>{p.title}</a></h2>
                  <p>{excerpt(p.body, 250)}</p>
                  <p class="meta"><Author name={p.author} /> {t('in')} {p.section} · <Time at={p.createdAt} /></p>
                </div>
                <form method="post" action={`/posts/${p.id}/save`}>
                  <input type="hidden" name="back" value="saved" /><button class="link" name="save" value="no">{t('Remove')}</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <Pager path="/saved" page={page} pages={q.pageOf(total)} />
      </>
    ))
  })

  // Tags

  app.get('/tags', async (c) => {
    const tags = await listTags(sql, web.viewable(c))
    return web.page(c, t('Tags'), (
      <>
        <h1>{t('Tags')}</h1>
        {tags.length ? (
          <ul class="topic-tags all">
            {tags.map((x) => <li><a href={tagPath(x)} rel="tag">{x.name} <span class="meta">{x.topics}<span class="unseen"> {x.topics === 1 ? t('topic') : t('topics')}</span></span></a></li>)}
          </ul>
        ) : <div class="empty-note"><p>{t('No topic has a tag yet.')}</p></div>}
      </>
    ), 200, { page: null, meta: { path: '/tags' } })
  })
  /** For the writing form. */
  app.get('/tags/suggest', async (c) => {
    const { user } = c.var.who
    const text = c.req.query('q') ?? ''
    if (!user || text.length > 50 || !web.limits.suggest.take(user.id)) return c.json([])
    return c.json((await listTags(sql, web.viewable(c), { like: tagSlug(text), limit: 10 })).map((x) => x.name))
  })
  app.get('/tags/:slug', async (c) => {
    const tag = await findTag(sql, { slug: c.req.param('slug') })
    const visible = await visibleSections(forum, c)
    const sections = visible.map((s) => s.id)
    const page = web.pageNumber(c)
    const readerId = c.var.who.user?.id
    const total = tag ? await q.countTagged(sql, tag.id, sections, readerId) : 0
    // The name of a tag that is only used where someone can't look stays out too.
    if (!tag || !total || page > q.pageOf(total)) return web.notFound(c)
    const topics = await q.findTopics(sql, { sections, tag: tag.id, order: 'active', limit: q.PAGE_SIZE, offset: (page - 1) * q.PAGE_SIZE, readerId })
    return web.page(c, onPage(tag.name, page), (
      <>
        <nav class="crumbs" aria-label={t('Where you are')}><a href="/tags">{t('All tags')}</a></nav>
        <div class="heading">
          <h1>{tag.name}</h1>
          {readerId && <WatchButton kind="tag" id={tag.id} on={await watches(sql, readerId, 'tag', tag.id)} title={t('Hear about new topics with this tag')} />}
        </div>
        {await topicList(forum, c, { topics, sections: visible, style: listStyles(web, c).topics })}
        <Pager path={tagPath(tag)} page={page} pages={q.pageOf(total)} />
      </>
    ), 200, { page: null, meta: { path: `${tagPath(tag)}${page > 1 ? `?page=${page}` : ''}`, description: t('Topics about {tag}', { tag: tag.name }), /* The topic itself says more. */ unlisted: total < 2 } })
  })

  // For search engines. Like the feeds, these only know what visitors see.

  app.get('/robots.txt', (c) => {
    c.header('Cache-Control', 'public, max-age=3600')
    return c.text(robotsText(forum))
  })
  /** Shows IndexNow that the key is ours. */
  app.get('/:key{[0-9a-f]{32}\\.txt}', (c) => {
    const { indexNow, indexNowKey } = forum.settings.all
    return indexNow && c.req.param('key') === `${indexNowKey}.txt` ? c.text(indexNowKey) : web.notFound(c)
  })
  app.get('/llms.txt', async (c) => {
    if (!readByAi(forum)) return web.notFound(c)
    const { origin } = forum.config
    const { name, description } = forum.settings.all
    const open = openSections(forum).filter((id) => !forum.permissions.isOwned(id))
    const sections = (await q.listSections(sql)).filter((s) => open.includes(s.id))
    const link = (words: string, path: string, more?: string) => `- [${oneLine(words)}](${origin}${path})${more ? `: ${oneLine(more)}` : ''}`
    const [popular, newest] = await Promise.all((['popular', 'new'] as const).map((order) => q.findTopics(sql, { sections: open, order, limit: 20 })))
    const list = (title: string, lines: string[]) => (lines.length ? [`## ${title}`, '', ...lines, ''] : [])
    c.header('Cache-Control', 'public, max-age=3600')
    return c.body([
      `# ${oneLine(name)}`, '', ...(description ? [`> ${oneLine(description)}`, ''] : []),
      t('A forum. Put .md after the address of a topic to read it as plain text.'), '',
      ...list(t('Sections'), sections.map((s) => link(s.name, `/s/${s.slug}`, s.description))),
      ...list(t('Most discussed'), popular!.map((x) => link(x.title, `${q.topicPath(x)}.md`))),
      ...list(t('Newest topics'), newest!.map((x) => link(x.title, `${q.topicPath(x)}.md`))),
      ...list(t('More'), [link(t('Every public page'), '/sitemap.xml'), link(t('Feed'), '/feed.xml')]),
    ].join('\n'), 200, { 'Content-Type': 'text/plain; charset=utf-8' })
  })
  const xml = async (c: C, body: ReturnType<typeof html>) =>
    c.body(`<?xml version="1.0" encoding="utf-8"?>\n${await body}`, 200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' })
  app.get('/sitemap.xml', async (c) => {
    const parts = await q.mapParts(sql, openSections(forum))
    return xml(c, html`<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${['places', ...parts].map((x) => html`<sitemap><loc>${forum.config.origin}/sitemap/${x}.xml</loc></sitemap>
`)}</sitemapindex>
`)
  })
  app.get('/sitemap/:part{places\\.xml|[0-9]{1,9}\\.xml}', async (c) => {
    const open = openSections(forum)
    const part = c.req.param('part').replace('.xml', '')
    const urls: { path: string; at?: Date | null }[] = part === 'places' ? [
      { path: '/' }, ...(forumPath(forum) === '/' ? [] : [{ path: forumPath(forum) }]), ...(await q.listSections(sql)).filter((s) => open.includes(s.id)).map((s) => ({ path: `/s/${s.slug}`, at: s.lastPostAt })),
      ...(await listPages(sql)).filter((p) => p.published).map((p) => ({ path: `/p/${p.slug}` })), ...(await listTags(sql, open)).filter((x) => x.topics > 1).map((x) => ({ path: tagPath(x) })),
    ] : (await q.mapTopics(sql, open, Number(part))).map((x) => ({ path: q.topicPath(x), at: x.changedAt }))
    if (!urls.length) return web.notFound(c)
    return xml(c, html`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(({ path, at }) => html`<url><loc>${forum.config.origin}${path}</loc>${at ? html`<lastmod>${at.toISOString()}</lastmod>` : ''}</url>
`)}</urlset>
`)
  })

  // Feeds. They hold what visitors see, also for members, because feed readers don't sign in.

  const feed = async (c: C, section: q.Section | null) => {
    const { origin } = forum.config
    const open = openSections(forum).filter((id) => (section ? id === section.id : !forum.permissions.isOwned(id)))
    if (section && !open.length) return web.notFound(c)
    const topics = await q.findTopics(sql, { sections: open, limit: 30 })
    const posts = await q.firstPosts(sql, topics.map((x) => x.id))
    const bodies = await renderBodies(sql, posts.map((p) => p.body), { hideSpoilers: true })
    const tags = await tagsOf(sql, topics.map((x) => x.id))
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
${(tags.get(x.id) ?? []).map((g) => html`<category term="${g.name}"/>`)}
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
