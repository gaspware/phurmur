import { raw } from 'hono/html'
import { everyBlock } from '../blocks/layout.ts'
import { t, tn } from '../core/i18n.ts'
import { renderMarkdown } from '../core/markdown.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Author, Field, Pager, Problem, Time } from '../web/parts.tsx'
import { findPage } from './pages.ts'
import { readerOf, visibleSection, visibleSections, visibleTopic } from './access.ts'
import { checkPost } from '../moderation/check.ts'
import { PostTools, StateTag, TopicTools } from '../moderation/parts.tsx'
import { Crumbs, SectionList } from './parts.tsx'
import * as q from './queries.ts'

const MAX_BODY = 20_000

export function forumRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  const parentOf = async (c: C, section: q.Section) => {
    const parent = section.parentId ? await visibleSection(forum, c, { id: section.parentId }) : null
    return parent ? [parent] : []
  }
  const BodyField = ({ label, value }: { label: string; value?: string }) => (
    <Field name="body" label={label} value={value} rows={8} required maxlength={MAX_BODY} help={t('You can use Markdown: **bold**, `code`, > quote, and lists.')} />
  )

  app.get('/', (c) => web.page(c, null, null, 200, { page: 'home' }))

  // For front pages without the section list, so a layout can't cut people off from the forum.
  const crumbHome = () => ([...everyBlock(forum.themes.layout('home'))].some((b) => b.type === 'sections') ? '/' : '/sections')
  app.get('/sections', async (c) => {
    const all = await visibleSections(forum, c)
    const top = all.filter((s) => !all.some((x) => x.id === s.parentId))
    return web.page(c, t('All sections'), <><h1>{t('All sections')}</h1><SectionList sections={top} all={all} /></>)
  })

  app.get('/s/:slug', async (c) => {
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    const page = web.pageNumber(c)
    if (!section) return web.notFound(c)
    const { topics, total } = await q.listTopics(sql, section.id, page, readerOf(c, section.id))
    if (page > q.pageOf(total)) return web.notFound(c)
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
        {below.length > 0 && <SectionList sections={below} all={all} />}
        {topics.length ? (
          <ul class="list">
            {topics.map((x) => (
              <li>
                <div>
                  <h2>
                    <a href={q.topicPath(x)}>{x.title}</a> {x.pinned && <span class="tag">{t('Pinned')}</span>} {x.locked && <span class="tag">{t('Locked')}</span>} <StateTag state={x.state} />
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
    ), 200, { page: 'section', section })
  })

  // Writing

  const mayNot = (c: C) => web.message(c, 403, t('You can’t write here'), t('Your account doesn’t have permission for this.'))
  /** Why a post can't be saved, or why it has to wait for a moderator. */
  const check = async (c: C, post: { sectionId: string; title: string | null; body: string }): Promise<{ problem?: string; hold?: string }> => {
    const { user, can } = c.var.who
    const { id } = user!
    if (post.title !== null && (!post.title || post.title.length > 150)) return { problem: t('Give the topic a title of at most 150 characters.') }
    if (!post.body || post.body.length > MAX_BODY) return { problem: t('Write a message of at most 20,000 characters.') }
    if (!web.limits.post.take(id)) return { problem: t('You are posting very quickly. Wait a minute and try again.') }
    const input = { memberId: id, ...post }
    // Moderators don't have to approve each other.
    const own = can('moderate', post.sectionId) ? {} : await checkPost(forum, input)
    if (own.problem) return own
    const theirs = await forum.ext.checkPost(input)
    return { problem: theirs.problem, hold: can('moderate', post.sectionId) ? undefined : (own.hold ?? theirs.hold) }
  }

  const newTopicPage = (c: C, section: q.Section, v: { title?: string; body?: string } = {}, problem?: string) =>
    web.page(c, t('New topic'), (
      <>
        <Crumbs home={crumbHome()} sections={[section]} />
        <h1>{t('New topic')}</h1>
        <Problem text={problem} />
        <form method="post" class="stack">
          <Field name="title" label={t('Title')} value={v.title} required maxlength={150} />
          <BodyField label={t('Message')} value={v.body} />
          <button>{t('Post topic')}</button>
        </form>
      </>
    ), problem ? 400 : 200)

  app.get('/s/:slug/new', async (c) => {
    if (!c.var.who.user) return web.toSignIn(c)
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    if (!section) return web.notFound(c)
    return c.var.who.can('topic.create', section.id) ? newTopicPage(c, section) : mayNot(c)
  })
  app.post('/s/:slug/new', async (c) => {
    const { user, can } = c.var.who
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    if (!section) return web.notFound(c)
    if (!user || !can('topic.create', section.id)) return mayNot(c)
    const f = await web.form(c)
    const v = { title: f.get('title').replace(/\s+/g, ' '), body: f.get('body') }
    const { problem, hold } = await check(c, { sectionId: section.id, ...v })
    if (problem) return newTopicPage(c, section, v, problem)
    const topic = await forum.createTopic({ sectionId: section.id, authorId: user.id, hold, ...v })
    return c.redirect(q.topicPath(topic), 303)
  })

  const mayReply = (topic: q.Topic, reader: q.Reader) => reader.moderator || (topic.state === 'shown' && !topic.locked)

  type Found = NonNullable<Awaited<ReturnType<typeof visibleTopic>>>
  const topicPage = async (c: C, { topic, section, reader }: Found, page: number, body?: string, problem?: string) => {
    const { who } = c.var
    const { user, can } = who
    const pages = q.pageOf(await q.lastNumber(sql, topic.id, reader))
    if (page > pages) return web.notFound(c)
    const posts = await q.listPosts(sql, topic.id, page, reader)
    const sections = reader.moderator ? (await visibleSections(forum, c)).filter((s) => can('topic.create', s.id)) : []
    const context = web.slotContext(c, topic)
    const [headers, actions, footers, bodies] = await Promise.all([
      forum.ext.slot('topic.header', [topic], context),
      forum.ext.slot('post.actions', posts, context),
      forum.ext.slot('post.footer', posts, context),
      Promise.all(posts.map((p) => forum.ext.postHtml(renderMarkdown(p.body), p))),
    ])
    return web.page(c, topic.title, (
      <>
        <Crumbs home={crumbHome()} sections={[...(await parentOf(c, section)), section]} />
        <h1>{topic.title}</h1>
        {(topic.pinned || topic.locked) && <p>{topic.pinned && <span class="tag">{t('Pinned')}</span>} {topic.locked && <span class="tag">{t('Locked')}</span>}</p>}
        {reader.moderator && <TopicTools topic={topic} sections={sections} />}
        {headers[0]!.length > 0 && <div class="notes">{headers[0]}</div>}
        {posts.map((p, i) => (
          <article class="post" id={`post-${p.number}`}>
            <header>
              <Author name={p.author} />
              <span class="tools">
                {topic.state === 'shown' && p.state === 'shown' && actions[i]}
                <PostTools post={p} topic={topic} who={who} moderator={reader.moderator} />
                <a class="meta" href={`/posts/${p.id}`}><Time at={p.createdAt} /></a>
              </span>
            </header>
            <div class="body">{raw(bodies[i]!)}</div>
            {footers[i]!.length > 0 && <div class="under">{footers[i]}</div>}
          </article>
        ))}
        {!posts.length && <p>{t('The posts on this page were hidden by a moderator.')}</p>}
        <Pager path={q.topicPath(topic)} page={page} pages={pages} />
        {topic.locked && <p>{t('This topic is locked, so it takes no more replies.')}</p>}
        {!mayReply(topic, reader) ? null : !user ? <p><a href={`/sign-in?next=${encodeURIComponent(q.topicPath(topic))}`}>{t('Sign in')}</a> {t('to reply.')}</p>
          : can('reply.create', section.id) && (
            <form method="post" action={`/t/${topic.id}/reply`} class="stack" id="reply">
              <Problem text={problem} />
              <BodyField label={t('Your reply')} value={body} />
              <button>{t('Post reply')}</button>
            </form>
          )}
      </>
    ), problem ? 400 : 200, { page: 'topic', topic, section })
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
    const body = (await web.form(c)).get('body')
    const { problem, hold } = await check(c, { sectionId: section.id, title: null, body })
    if (problem) return topicPage(c, found, q.pageOf(await q.lastNumber(sql, topic.id, reader)), body, problem)
    const post = await forum.createReply({ topicId: topic.id, authorId: user.id, body, hold })
    return post ? c.redirect(q.postPath(topic, post.number), 303) : web.notFound(c)
  })

  // The admin's own pages

  app.get('/p/:slug', async (c) => {
    const page = await findPage(sql, { slug: c.req.param('slug') })
    const draft = page && c.get('draft')?.layouts[`page-${page.id}`]
    if (!page || !(page.published || c.var.who.isAdmin || c.get('draft'))) return web.notFound(c)
    return web.page(c, page.title, <h1 class={page.showTitle ? undefined : 'unseen'}>{page.title}</h1>, 200, { page: 'own', layout: draft ?? page.layout })
  })
}
