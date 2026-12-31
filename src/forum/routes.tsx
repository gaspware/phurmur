import { raw } from 'hono/html'
import { t, tn } from '../core/i18n.ts'
import { renderMarkdown } from '../core/markdown.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Author, Field, Pager, Problem, Time } from '../web/parts.tsx'
import * as q from './queries.ts'

const MAX_BODY = 20_000

export function forumRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  // Hidden sections answer "not found", so their names don't leak.
  const visibleSection = async (c: C, by: Parameters<typeof q.findSection>[1]) => {
    const section = await q.findSection(sql, by)
    return section && c.var.who.can('section.view', section.id) ? section : null
  }
  const visibleSections = async (c: C) => (await q.listSections(sql)).filter((s) => c.var.who.can('section.view', s.id))

  const SectionList = ({ sections, all }: { sections: q.SectionSummary[]; all: q.SectionSummary[] }) => (
    <ul class="list">
      {sections.map((s) => {
        const below = all.filter((x) => x.parentId === s.id)
        // Counts what is in the sections below too, or a busy section would look empty.
        const both = [s, ...below]
        const latest = both.map((x) => x.lastPostAt).filter((d) => d !== null).sort((a, b) => +b - +a)[0]
        return (
          <li>
            <div>
              <h2><a href={`/s/${s.slug}`}>{s.name}</a></h2>
              {s.description && <p>{s.description}</p>}
              {below.length > 0 && <p class="below">{below.map((x) => <a href={`/s/${x.slug}`}>{x.name}</a>)}</p>}
            </div>
            <p class="meta">
              {tn('{n} topic', '{n} topics', both.reduce((n, x) => n + x.topics, 0))}
              {latest && <><br />{t('Latest')} <Time at={latest} /></>}
            </p>
          </li>
        )
      })}
    </ul>
  )
  const Crumbs = ({ sections }: { sections: q.Section[] }) => (
    <p class="crumbs"><a href="/">{t('All sections')}</a>{sections.map((s) => <> / <a href={`/s/${s.slug}`}>{s.name}</a></>)}</p>
  )
  const parentOf = async (c: C, section: q.Section) => {
    const parent = section.parentId ? await visibleSection(c, { id: section.parentId }) : null
    return parent ? [parent] : []
  }
  const BodyField = ({ label, value }: { label: string; value?: string }) => (
    <Field name="body" label={label} value={value} rows={8} required maxlength={MAX_BODY} help={t('You can use Markdown: **bold**, `code`, > quote, and lists.')} />
  )

  app.get('/', async (c) => {
    const all = await visibleSections(c)
    const top = all.filter((s) => !s.parentId || !all.some((x) => x.id === s.parentId))
    return web.page(c, null, (
      <>
        <h1>{forum.settings.all.name}</h1>
        {top.length ? <SectionList sections={top} all={all} /> : <p>{t('There is nothing here for you to see yet.')}</p>}
      </>
    ))
  })

  app.get('/s/:slug', async (c) => {
    const section = await visibleSection(c, { slug: c.req.param('slug') })
    const page = web.pageNumber(c)
    if (!section || page > q.pageOf(section.topics)) return web.notFound(c)
    const all = await visibleSections(c)
    const below = all.filter((s) => s.parentId === section.id)
    const topics = await q.listTopics(sql, section.id, page)
    return web.page(c, section.name, (
      <>
        <Crumbs sections={await parentOf(c, section)} />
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
                  <h2><a href={q.topicPath(x)}>{x.title}</a></h2>
                  <p class="meta">{t('Started by')} <Author name={x.author} /></p>
                </div>
                <p class="meta">{tn('{n} reply', '{n} replies', x.replyCount)}<br />{t('Latest')} <Time at={x.lastPostAt} /></p>
              </li>
            ))}
          </ul>
        ) : <p>{t('No topics yet.')}</p>}
        <Pager path={`/s/${section.slug}`} page={page} pages={q.pageOf(section.topics)} />
      </>
    ))
  })

  // Writing

  const mayNot = (c: C) => web.message(c, 403, t('You can’t write here'), t('Your account doesn’t have permission for this.'))
  /** Why a post can't be saved, or undefined when it can. */
  const problemWith = async (c: C, post: { sectionId: string; title: string | null; body: string }) => {
    const { id } = c.var.who.user!
    if (post.title !== null && (!post.title || post.title.length > 150)) return t('Give the topic a title of at most 150 characters.')
    if (!post.body || post.body.length > MAX_BODY) return t('Write a message of at most 20,000 characters.')
    if (!web.limits.post.take(id)) return t('You are posting very quickly. Wait a minute and try again.')
    return forum.ext.checkPost({ memberId: id, ...post })
  }

  const newTopicPage = (c: C, section: q.Section, v: { title?: string; body?: string } = {}, problem?: string) =>
    web.page(c, t('New topic'), (
      <>
        <Crumbs sections={[section]} />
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
    const section = await visibleSection(c, { slug: c.req.param('slug') })
    if (!section) return web.notFound(c)
    return c.var.who.can('topic.create', section.id) ? newTopicPage(c, section) : mayNot(c)
  })
  app.post('/s/:slug/new', async (c) => {
    const { user, can } = c.var.who
    const section = await visibleSection(c, { slug: c.req.param('slug') })
    if (!section) return web.notFound(c)
    if (!user || !can('topic.create', section.id)) return mayNot(c)
    const f = await web.form(c)
    const v = { title: f.get('title').replace(/\s+/g, ' '), body: f.get('body') }
    const problem = await problemWith(c, { sectionId: section.id, ...v })
    if (problem) return newTopicPage(c, section, v, problem)
    const topic = await forum.createTopic({ sectionId: section.id, authorId: user.id, ...v })
    return c.redirect(q.topicPath(topic), 303)
  })

  const topicPage = async (c: C, topic: q.Topic, section: q.Section, page: number, body?: string, problem?: string) => {
    const { user, can } = c.var.who
    const posts = await q.listPosts(sql, topic.id, page)
    const context = web.slotContext(c, topic)
    const [headers, actions, footers, bodies] = await Promise.all([
      forum.ext.slot('topic.header', [topic], context),
      forum.ext.slot('post.actions', posts, context),
      forum.ext.slot('post.footer', posts, context),
      Promise.all(posts.map((p) => forum.ext.postHtml(renderMarkdown(p.body), p))),
    ])
    return web.page(c, topic.title, (
      <>
        <Crumbs sections={[...(await parentOf(c, section)), section]} />
        <h1>{topic.title}</h1>
        {headers[0]!.length > 0 && <div class="notes">{headers[0]}</div>}
        {posts.map((p, i) => (
          <article class="post" id={`post-${p.number}`}>
            <header>
              <Author name={p.author} />
              <span class="tools">
                {actions[i]}
                <a class="meta" href={q.postPath(topic, p.number)}><Time at={p.createdAt} /></a>
              </span>
            </header>
            <div class="body">{raw(bodies[i]!)}</div>
            {footers[i]!.length > 0 && <div class="under">{footers[i]}</div>}
          </article>
        ))}
        <Pager path={q.topicPath(topic)} page={page} pages={q.pageOf(topic.replyCount + 1)} />
        {!user ? <p><a href={`/sign-in?next=${encodeURIComponent(q.topicPath(topic))}`}>{t('Sign in')}</a> {t('to reply.')}</p>
          : can('reply.create', section.id) && (
            <form method="post" action={`/t/${topic.id}/reply`} class="stack" id="reply">
              <Problem text={problem} />
              <BodyField label={t('Your reply')} value={body} />
              <button>{t('Post reply')}</button>
            </form>
          )}
      </>
    ), problem ? 400 : 200)
  }

  const visibleTopic = async (c: C, id: string) => {
    const topic = await q.findTopic(sql, id)
    const section = topic && (await visibleSection(c, { id: topic.sectionId }))
    return section ? { topic, section } : null
  }

  app.get(`/t/:id${ID}/:slug?`, async (c) => {
    const found = await visibleTopic(c, c.req.param('id'))
    const page = web.pageNumber(c)
    if (!found || page > q.pageOf(found.topic.replyCount + 1)) return web.notFound(c)
    const path = q.topicPath(found.topic)
    if (c.req.path !== path) return c.redirect(page > 1 ? `${path}?page=${page}` : path, 301)
    return topicPage(c, found.topic, found.section, page)
  })
  app.post(`/t/:id${ID}/reply`, async (c) => {
    const { user, can } = c.var.who
    const found = await visibleTopic(c, c.req.param('id'))
    if (!found) return web.notFound(c)
    const { topic, section } = found
    if (!user || !can('reply.create', section.id)) return mayNot(c)
    const body = (await web.form(c)).get('body')
    const problem = await problemWith(c, { sectionId: section.id, title: null, body })
    if (problem) return topicPage(c, topic, section, q.pageOf(topic.replyCount + 1), body, problem)
    const post = await forum.createReply({ topicId: topic.id, authorId: user.id, body })
    return post ? c.redirect(q.postPath(topic, post.number), 303) : web.notFound(c)
  })
}
