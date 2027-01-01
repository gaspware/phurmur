import { raw } from 'hono/html'
import { everyBlock } from '../blocks/layout.ts'
import { t, tn } from '../core/i18n.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Author, Avatar, Pager, Time } from '../web/parts.tsx'
import { findPage } from './pages.ts'
import { type Found, readerOf, visiblePost, visibleSection, visibleSections, visibleTopic } from './access.ts'
import { PostTools, StateTag, TopicTools } from '../moderation/parts.tsx'
import { dropDraft } from './drafts.ts'
import { Crumbs, New, SectionList } from './parts.tsx'
import * as q from './queries.ts'
import { firstUnread, follows, markRead, setFollow, unreadOf, unreadSections } from './reading.ts'
import { renderBodies } from './render.ts'
import { createWriting, mayReply, WriterTools, writingRoutes, type Written } from './writing.tsx'

export function forumRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  const parentOf = async (c: C, section: q.Section) => {
    const parent = section.parentId ? await visibleSection(forum, c, { id: section.parentId }) : null
    return parent ? [parent] : []
  }
  app.get('/', (c) => web.page(c, null, null, 200, { page: 'home', feed: '/feed.xml' }))

  const writing = createWriting(web)
  const { mayNot, check, handle, startText, WriteForm } = writing

  // For front pages without the section list, so a layout can't cut people off from the forum.
  const crumbHome = () => ([...everyBlock(forum.themes.layout('home'))].some((b) => b.type === 'sections') ? '/' : '/sections')
  writingRoutes(app, web, writing, crumbHome)

  app.get('/sections', async (c) => {
    const all = await visibleSections(forum, c)
    const top = all.filter((s) => !all.some((x) => x.id === s.parentId))
    return web.page(c, t('All sections'), <><h1>{t('All sections')}</h1><SectionList sections={top} all={all} unread={await unreadSections(sql, c.var.who.user?.id)} /></>)
  })

  app.get('/s/:slug', async (c) => {
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    const page = web.pageNumber(c)
    if (!section) return web.notFound(c)
    const { topics, total } = await q.listTopics(sql, section.id, page, readerOf(c, section.id))
    if (page > q.pageOf(total)) return web.notFound(c)
    const unread = await unreadOf(sql, c.var.who.user?.id, topics.map((x) => x.id))
    const all = await visibleSections(forum, c)
    const below = all.filter((s) => s.parentId === section.id)
    return web.page(c, section.name, (
      <>
        <Crumbs home={crumbHome()} sections={await parentOf(c, section)} />
        <div class="heading">
          <h1>{section.name}</h1>
          {(!c.var.who.user || c.var.who.can('topic.create', section.id)) && <a class="button" href={`/s/${section.slug}/new`}>{t('New topic')}</a>}
        </div>
        {section.description && <p>{section.description}</p>}
        {below.length > 0 && <SectionList sections={below} all={all} unread={await unreadSections(sql, c.var.who.user?.id)} />}
        {topics.length ? (
          <ul class="list">
            {topics.map((x) => (
              <li class={unread.has(x.id) ? 'unread' : undefined}>
                <div>
                  <h2>
                    <a href={q.topicPath(x)}>{x.title}</a> {unread.has(x.id) && <New href={`/unread/${x.id}`} />} {x.pinned && <span class="tag">{t('Pinned')}</span>} {x.locked && <span class="tag">{t('Locked')}</span>} <StateTag state={x.state} />
                  </h2>
                  <p class="meta">{t('Started by')} <Author name={x.author} /></p>
                </div>
                <p class="meta">{tn('{n} reply', '{n} replies', x.replyCount)}<br />{t('Latest')} <Time at={x.lastPostAt} /></p>
              </li>
            ))}
          </ul>
        ) : <p>{t('No topics yet.')}</p>}
        <Pager path={`/s/${section.slug}`} page={page} pages={q.pageOf(total)} />
      </>
    ), 200, { page: 'section', section, feed: `/s/${section.slug}/feed.xml` })
  })

  const topicPage = async (c: C, found: Found, page: number, written?: Written) => {
    const { topic, section, reader } = found
    const { who } = c.var
    const { user, can } = who
    const pages = q.pageOf(await q.lastNumber(sql, topic.id, reader))
    if (page > pages) return web.notFound(c)
    const posts = await q.listPosts(sql, topic.id, page, reader)
    const quoted = user && c.req.query('quote')
    const mayWrite = !!user && mayReply(topic, reader) && can('reply.create', section.id)
    const from = mayWrite && quoted && /^[1-9]\d{0,17}$/.test(quoted) ? await visiblePost(forum, c, quoted) : null
    const v = !mayWrite ? null : (written ?? (await startText(c, { topicId: topic.id }, from?.topic.id === topic.id ? from : null)))
    const [first, following] = user ? await Promise.all([firstUnread(sql, user.id, topic.id, reader), follows(sql, user.id, topic.id)]) : [null, false]
    if (user && posts.length) await markRead(sql, user.id, topic.id, posts.at(-1)!.number)
    const sections = reader.moderator ? (await visibleSections(forum, c)).filter((s) => can('topic.create', s.id)) : []
    const context = web.slotContext(c, topic)
    const [headers, actions, footers, bodies] = await Promise.all([
      forum.ext.slot('topic.header', [topic], context),
      forum.ext.slot('post.actions', posts, context),
      forum.ext.slot('post.footer', posts, context),
      renderBodies(sql, posts.map((p) => p.body)).then((all) => Promise.all(all.map((body, i) => forum.ext.postHtml(body, posts[i]!)))),
    ])
    return web.page(c, topic.title, (
      <>
        <Crumbs home={crumbHome()} sections={[...(await parentOf(c, section)), section]} />
        <h1>{topic.title}</h1>
        {(topic.pinned || topic.locked) && <p>{topic.pinned && <span class="tag">{t('Pinned')}</span>} {topic.locked && <span class="tag">{t('Locked')}</span>}</p>}
        {user && (
          <form method="post" action={`/t/${topic.id}/follow`} class="follow">
            <button class="link" name="follow" value={following ? 'no' : 'yes'}>{following ? t('Stop following') : t('Follow this topic')}</button>
          </form>
        )}
        {reader.moderator && <TopicTools topic={topic} sections={sections} />}
        {headers[0]!.length > 0 && <div class="notes">{headers[0]}</div>}
        {posts.map((p, i) => (
          <>
          {first !== null && first > 1 && p.number === first && <p class="since">{t('New since your last visit')}</p>}
          <article class="post" id={`post-${p.number}`}>
            <header>
              <span class="by"><Avatar name={p.author} src={p.avatar} /><Author name={p.author} /></span>
              <span class="tools">
                {topic.state === 'shown' && p.state === 'shown' && actions[i]}
                <WriterTools found={{ ...found, post: p }} who={who} page={page} />
                <PostTools post={p} topic={topic} who={who} moderator={reader.moderator} />
                <a class="meta" href={`/posts/${p.id}`}><Time at={p.createdAt} /></a>
              </span>
            </header>
            <div class="body">{raw(bodies[i]!)}</div>
            {p.editedAt && (
              <p class="meta under">
                {t('Edited')} <Time at={p.editedAt} /> {reader.moderator && <a href={`/posts/${p.id}/history`}>{t('Earlier versions')}</a>}
              </p>
            )}
            {footers[i]!.length > 0 && <div class="under">{footers[i]}</div>}
          </article>
          </>
        ))}
        {!posts.length && <p>{t('The posts on this page were hidden by a moderator.')}</p>}
        <Pager path={q.topicPath(topic)} page={page} pages={pages} />
        {topic.locked && <p>{t('This topic is locked, so it takes no more replies.')}</p>}
        {!mayReply(topic, reader) ? null : !user ? <p><a href={`/sign-in?next=${encodeURIComponent(q.topicPath(topic))}`}>{t('Sign in')}</a> {t('to reply.')}</p>
          : v && <WriteForm c={c} v={v} id="reply" action={`/t/${topic.id}/reply`} label={t('Your reply')} button={t('Post reply')} place={{ topicId: topic.id }} />}
      </>
    ), written?.problem ? 400 : 200, { page: 'topic', topic, section })
  }

  app.get(`/t/:id${ID}/:slug?`, async (c) => {
    const found = await visibleTopic(forum, c, c.req.param('id'))
    const page = web.pageNumber(c)
    if (!found) {
      const into = await q.mergedInto(sql, c.req.param('id'))
      const target = into && (await visibleTopic(forum, c, into))
      return target ? c.redirect(q.topicPath(target.topic), 301) : web.notFound(c)
    }
    const path = q.topicPath(found.topic)
    if (c.req.path !== path) return c.redirect(page > 1 ? `${path}?page=${page}` : path, 301)
    return topicPage(c, found, page)
  })
  app.post(`/t/:id${ID}/reply`, async (c) => {
    const { user, can } = c.var.who
    const found = await visibleTopic(forum, c, c.req.param('id'))
    if (!found) return web.notFound(c)
    const { topic, section, reader } = found
    if (!user || !can('reply.create', section.id) || !mayReply(topic, reader)) return mayNot(c)
    const f = await web.form(c)
    const body = f.get('body')
    const place = { topicId: topic.id }
    const again = async (v: Written) => topicPage(c, found, q.pageOf(await q.lastNumber(sql, topic.id, reader)), v)
    const other = await handle(c, f, { body }, place)
    if (other) return again(other)
    const { problem, hold } = await check(c, { sectionId: section.id, title: null, body, postId: null })
    if (problem) return again({ body, problem })
    const post = await forum.createReply({ ...place, authorId: user.id, body, hold })
    await dropDraft(sql, user.id, place)
    return post ? c.redirect(q.postPath(topic, post.number), 303) : web.notFound(c)
  })

  app.post(`/t/:id${ID}/follow`, async (c) => {
    const { user } = c.var.who
    const found = user && (await visibleTopic(forum, c, c.req.param('id')))
    if (!user || !found) return web.notFound(c)
    await setFollow(sql, user.id, found.topic.id, (await web.form(c)).get('follow') === 'yes')
    return c.redirect(q.topicPath(found.topic), 303)
  })

  // The admin's own pages

  app.get('/p/:slug', async (c) => {
    const page = await findPage(sql, { slug: c.req.param('slug') })
    const draft = page && c.get('draft')?.layouts[`page-${page.id}`]
    if (!page || !(page.published || c.var.who.isAdmin || c.get('draft'))) return web.notFound(c)
    return web.page(c, page.title, <h1 class={page.showTitle ? undefined : 'unseen'}>{page.title}</h1>, 200, { page: 'own', layout: draft ?? page.layout })
  })
}
