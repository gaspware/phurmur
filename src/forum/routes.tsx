import { html, raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import { everyBlock } from '../blocks/layout.ts'
import { t, tn } from '../core/i18n.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Icon } from '../web/icons.tsx'
import { Author, Avatar, onPage, Pager, Time } from '../web/parts.tsx'
import { excerpt, firstImage } from '../core/markdown.ts'
import { titlesOf } from '../members/levels.ts'
import { listIgnored } from '../members/ignores.ts'
import { forumPath, frontRoutes } from './front.tsx'
import { findPage } from './pages.ts'
import { type Found, mayReply, readerOf, visiblePost, visibleSection, visibleSections, visibleTopic } from './access.ts'
import { Pick, PickPosts, PickTopics, postTools, StateTag, TopicTools } from '../moderation/parts.tsx'
import { openSections, readByAi, topicText } from './engines.ts'
import { dropDraft } from './drafts.ts'
import { Crumbs, listStyles, SectionIcon, sectionList, Tags, topicList } from './parts.tsx'
import { savedOf, setSaved } from './saved.ts'
import { tagsOf } from './tags.ts'
import * as q from './queries.ts'
import { firstUnread, follows, markRead } from './reading.ts'
import { renderBodies } from './render.ts'
import { WatchButton, watches } from './watching.tsx'
import { createWriting, mayWithdraw, WriterTools, writingRoutes, type Written } from './writing.tsx'

/** Below a post: what extensions show, such as reactions, and what you can do with it. */
const PostFoot = ({ tools, actions, footer, children }: { tools: Child[]; actions: unknown[]; footer: unknown[]; children?: Child }) => (
  <footer>
    <div>{footer as Child[]}</div>
    <div class="tools">
      {actions as Child[]}{children}
      {tools.length > 0 && (
        <details class="menu"><summary title={t('More')}><Icon name="more" /><span class="unseen">{t('More')}</span></summary><div>{tools}</div></details>
      )}
    </div>
  </footer>
)

export function forumRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  const parentOf = async (c: C, section: q.Section) => {
    const parent = section.parentId ? await visibleSection(forum, c, { id: section.parentId }) : null
    return parent ? [parent] : []
  }
  frontRoutes(app, web)

  const writing = createWriting(web)
  const { mayNot, check, handle, startText, WriteForm } = writing

  // For front pages without the section list, so a layout can't cut people off from the forum.
  const crumbHome = () => ([...everyBlock(forum.themes.layout('home'))].some((b) => b.type === 'sections') ? forumPath(forum) : '/sections')
  const crumbStart = (section: q.Section) => (section.extension && forum.ext.spaceHome(section.extension)) || { home: crumbHome() }
  writingRoutes(app, web, writing, crumbStart)

  app.get('/sections', async (c) => {
    const all = (await visibleSections(forum, c)).filter((s) => !s.extension)
    const top = all.filter((s) => !all.some((x) => x.id === s.parentId))
    return web.page(c, t('All sections'), <><h1>{t('All sections')}</h1>{await sectionList(sql, c, { sections: top, all, style: listStyles(web, c).sections })}</>, 200, { page: null, meta: { path: '/sections' } })
  })

  /** Where to start a topic, for the button that is on every page. */
  app.get('/new', async (c) => {
    if (!c.var.who.user) return web.toSignIn(c)
    const all = await visibleSections(forum, c)
    const mine = c.var.who.user.groups
    const open = all.filter((s) => c.var.who.can('topic.create', s.id) && forum.permissions.isAmong(s.id, mine))
    if (!open.length) return mayNot(c)
    if (open.length === 1) return c.redirect(`/s/${open[0]!.slug}/new`)
    return web.page(c, t('New topic'), (
      <>
        <h1>{t('What is it about?')}</h1>
        <p class="lead">{t('Choose where the topic belongs.')}</p>
        <ul class="section-cards pick">
          {open.map((s) => (
            <li class={`panel ${s.colour && `colour-${s.colour}`}`}>
              <div class="card-head"><SectionIcon section={s} /><h2><a href={`/s/${s.slug}/new`}>{s.name}</a></h2></div>
              {s.parentId && <p class="meta">{t('In {section}', { section: all.find((x) => x.id === s.parentId)?.name ?? '' })}</p>}
              {s.description && <p>{s.description}</p>}
            </li>
          ))}
        </ul>
      </>
    ))
  })

  app.get('/s/:slug', async (c) => {
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    const page = web.pageNumber(c)
    if (!section) return web.notFound(c)
    const { topics, total } = await q.listTopics(sql, section.id, page, readerOf(c, section.id))
    if (page > q.pageOf(total)) return web.notFound(c)
    const all = await visibleSections(forum, c)
    const below = all.filter((s) => s.parentId === section.id)
    const styles = listStyles(web, c)
    const moderates = web.moderated(c).includes(section.id)
    const picking = moderates && c.req.query('pick') !== undefined && topics.length > 0
    const [notes] = await forum.ext.slot('section.header', [section], web.slotContext(c))
    const above = await parentOf(c, section)
    return web.page(c, onPage(section.name, page), (
      <>
        <Crumbs {...crumbStart(section)} sections={above} />
        <div class="heading">
          <h1 class="by"><SectionIcon section={section} />{section.name}</h1>
          <div class="row">
            {c.var.who.user && <WatchButton kind="section" id={section.id} on={await watches(sql, c.var.who.user.id, 'section', section.id)} title={t('Hear about new topics here')} />}
            {(!c.var.who.user || c.var.who.can('topic.create', section.id)) && <a class="button" href={`/s/${section.slug}/new`}>{forum.ext.topicPage(section.id)?.write ?? t('New topic')}</a>}
          </div>
        </div>
        {section.description && <p class="lead">{section.description}</p>}
        {notes!.length > 0 && <div class="notes">{notes}</div>}
        {below.length > 0 && await sectionList(sql, c, { sections: below, all, style: styles.sections })}
        {picking ? <PickTopics section={section} sections={all.filter((s) => c.var.who.can('topic.create', s.id))} page={page} />
          : moderates && topics.length > 0 && <p class="meta"><a href={`/s/${section.slug}?pick&page=${page}`} rel="nofollow">{t('Pick several topics')}</a></p>}
        {topics.length ? await topicList(forum, c, { topics, style: styles.topics, picking }) : (
          <div class="empty-note"><Icon name="talk" /><p>{t('No topics yet.')}{!c.var.who.user || c.var.who.can('topic.create', section.id) ? ` ${t('Start the first one.')}` : ''}</p></div>
        )}
        <Pager path={`/s/${section.slug}`} page={page} pages={q.pageOf(total)} />
      </>
    ), 200, {
      page: 'section', section, feed: `/s/${section.slug}/feed.xml`,
      meta: { path: `/s/${section.slug}${page > 1 ? `?page=${page}` : ''}`, description: section.description,
        data: c.var.who.user ? undefined : [pathData([[forum.settings.all.name, '/'], ...[...above, section].map((s): [string, string] => [s.name, `/s/${s.slug}`])])] },
    })
  })

  /** Where a page is, for search engines. */
  const pathData = (steps: [name: string, path: string][]) => ({
    '@type': 'BreadcrumbList', itemListElement: steps.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: forum.config.origin + path })),
  })

  /** For search engines. Only visitors get the posts as data, because members don't need it. */
  const metaOf = async ({ topic, posts, page, article, above, tags }: { topic: q.Topic; posts: q.Post[]; page: number; article: boolean; above: q.Section[]; tags: string[] }, full: boolean) => {
    const { origin } = forum.config
    const first = posts[0]?.number === 1 ? posts[0] : null
    const path = `${q.topicPath(topic)}${page > 1 ? `?page=${page}` : ''}`
    const image = first && firstImage(first.body)
    const meta = { path, article: true, description: first ? excerpt(first.body, 200) : undefined, image }
    if (!full) return meta
    const person = (name: string | null) => ({ '@type': 'Person', name: name ?? t('Deleted member'), ...(name ? { url: `${origin}/u/${encodeURIComponent(name)}` } : {}) })
    const said = (p: q.Post) => ({
      text: excerpt(p.body, 5000), author: person(p.author), datePublished: p.createdAt, ...(p.editedAt ? { dateModified: p.editedAt } : {}), url: `${origin}${q.postPath(topic, p.number)}`,
    })
    const url = `${origin}${q.topicPath(topic)}`
    const more = { ...(image ? { image: `${origin}${image}` } : {}), ...(tags.length ? { keywords: tags.join(', ') } : {}) }
    const answerId = first && !article && topic.replyCount > 0 ? await forum.ext.answerTo(topic) : null
    // Only when it is on this page, because what the data says must be there to read.
    const answer = answerId && posts.find((p) => p.id === answerId && p.number > 1)
    const main = answer ? {
      '@type': 'QAPage', mainEntity: {
        '@type': 'Question', name: topic.title, ...said(first!), url, ...more, answerCount: topic.replyCount, acceptedAnswer: { '@type': 'Answer', ...said(answer) },
      },
    } : {
      '@type': article ? 'Article' : 'DiscussionForumPosting', headline: topic.title,
      ...(first ? said(first) : { author: person(topic.author), datePublished: topic.createdAt }), url, mainEntityOfPage: `${origin}${path}`, ...more,
      isPartOf: { '@type': 'CreativeWork', name: above.at(-1)!.name, url: `${origin}/s/${above.at(-1)!.slug}` },
      commentCount: topic.replyCount,
      interactionStatistic: { '@type': 'InteractionCounter', interactionType: 'https://schema.org/CommentAction', userInteractionCount: topic.replyCount },
      comment: posts.filter((p) => p.number > 1).map((p) => ({ '@type': 'Comment', ...said(p) })),
    }
    const way = pathData([[forum.settings.all.name, '/'], ...above.map((s): [string, string] => [s.name, `/s/${s.slug}`]), [topic.title, q.topicPath(topic)]])
    return { ...meta, data: [main, way], text: readByAi(forum) ? `${q.topicPath(topic)}.md${page > 1 ? `?page=${page}` : ''}` : undefined }
  }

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
    const picking = reader.moderator && c.req.query('pick') !== undefined
    const sections = reader.moderator ? (await visibleSections(forum, c)).filter((s) => can('topic.create', s.id)) : []
    const context = web.slotContext(c, topic)
    const texts = posts.map((p) => p.body)
    const [headers, beside, actions, footers, bodies, tags, saved, ignored, titles] = await Promise.all([
      forum.ext.slot('topic.header', [topic], context),
      forum.ext.slot('post.author', posts, context),
      forum.ext.slot('post.actions', posts, context),
      forum.ext.slot('post.footer', posts, context),
      forum.previews.cards(texts).then((cards) => renderBodies(sql, texts, { cards })).then((all) => Promise.all(all.map((body, i) => forum.ext.postHtml(body, posts[i]!)))),
      tagsOf(sql, [topic.id]), savedOf(sql, user?.id, posts.map((p) => p.id)), user ? listIgnored(sql, user.id) : [], titlesOf(forum, posts.map((p) => p.authorId)),
    ])
    const unwanted = new Set(ignored.map((x) => x.id))
    const menus = posts.map((post) => [
      ...(mayWithdraw(who, { ...found, post }) ? [<a href={`/posts/${post.id}/withdraw`}>{t('Delete')}</a>] : []),
      ...postTools({ post, topic, who, moderator: reader.moderator }),
    ])
    const footOf = (p: q.Post, i: number) => (
      <PostFoot tools={menus[i]!} actions={topic.state === 'shown' && p.state === 'shown' ? actions[i]! : []} footer={footers[i]!}>
        {user && topic.state === 'shown' && p.state === 'shown' && (
          <form method="post" action={`/posts/${p.id}/save`}>
            <button class="link" name="save" value={saved.has(p.id) ? 'no' : 'yes'} aria-pressed={saved.has(p.id) ? 'true' : 'false'}><Icon name="save" />{saved.has(p.id) ? t('Saved') : t('Save')}</button>
          </form>
        )}
        <WriterTools found={{ ...found, post: p }} who={who} page={page} />
      </PostFoot>
    )
    const shownBy = forum.ext.topicPage(section.id)
    const main = posts[0]?.number === 1 && !picking && !(posts[0].authorId && unwanted.has(posts[0].authorId)) ? posts[0] : null
    const design = (main && await shownBy?.render({
      ...context(shownBy.extension), topic, section, post: main,
      body: raw(bodies[0]!), tags: html`${<Tags tags={tags.get(topic.id)} />}`, tools: html`${footOf(main, 0)}`,
    })) || null
    /** The replies to a topic that an extension shows, also on the pages after the first. */
    const comments = !!design || (!!shownBy && page > 1)
    const above = [...(await parentOf(c, section)), section]
    return web.page(c, onPage(topic.title, page), (
      <>
        <Crumbs {...crumbStart(section)} sections={above} />
        {design ? (
          <>
            {topic.state !== 'shown' && <p><StateTag state={topic.state} /></p>}
            <article class="designed" id="post-1">{design}</article>
            <h2 class="comments" id="comments">{t('Comments')}</h2>
          </>
        ) : <h1>{comments ? <a href={q.topicPath(topic)}>{topic.title}</a> : topic.title}</h1>}
        {!comments && <Tags tags={tags.get(topic.id)} />}
        <div class="topic-bar">
          {topic.pinned && <span class="tag">{t('Pinned')}</span>}{topic.locked && <span class="tag">{t('Locked')}</span>}
          <span class="meta" data-replies>{comments ? tn('{n} comment', '{n} comments', topic.replyCount) : tn('{n} reply', '{n} replies', topic.replyCount)}</span>
          {first !== null && first > 1 && <a href={q.postPath(topic, first)}>{t('Go to the first new post')}</a>}
          {user && (
            <form method="post" action={`/t/${topic.id}/follow`}>
              <button class="button quiet" name="follow" value={following ? 'no' : 'yes'}><Icon name="bell" />{following ? t('Stop following') : t('Follow')}</button>
            </form>
          )}
          {v && <a class="button" href="#reply"><Icon name="reply" />{comments ? t('Write a comment') : t('Reply')}</a>}
        </div>
        {picking ? <PickPosts topic={topic} sections={sections} path={q.topicPath(topic)} page={page} />
          : reader.moderator && <TopicTools topic={topic} sections={sections} pick={`${q.topicPath(topic)}?pick&page=${page}`} />}
        {headers[0]!.length > 0 && <div class="notes">{headers[0]}</div>}
        <div class="posts" data-live={page === pages ? `topic=${topic.id}` : undefined} data-first={design ? 1 : undefined} data-new={comments ? t('New comments') : t('New replies')}>
        {posts.map((p, i) => p === main && design ? null : (
          <>
          {first !== null && first > 1 && p.number === first && <p class="since">{t('New since your last visit')}</p>}
          <article class="post" id={`post-${p.number}`}>
            <header>
              <span class="by">{picking && <Pick id={p.id} label={`${p.author ?? t('Deleted member')}, ${p.number}`} />}<Avatar name={p.author} src={p.avatar} /><Author name={p.author} />{p.authorId && titles.has(p.authorId) && <span class="tag">{titles.get(p.authorId)}</span>}{beside[i]}<StateTag state={p.number === 1 ? topic.state : p.state} /></span>
              <span class="meta">
                {p.editedAt && <>{t('Edited')} <Time at={p.editedAt} /> · </>}<a href={`/posts/${p.id}`}><Time at={p.createdAt} /></a>
              </span>
            </header>
            {p.authorId && unwanted.has(p.authorId)
              ? <details class="ignored"><summary>{t('You ignore {name}. Show what they wrote', { name: p.author! })}</summary><div class="body">{raw(bodies[i]!)}</div></details>
              : <div class="body">{raw(bodies[i]!)}</div>}
            {footOf(p, i)}
          </article>
          </>
        ))}
        </div>
        {!posts.length && <p>{t('The posts on this page were hidden by a moderator.')}</p>}
        <Pager path={q.topicPath(topic)} page={page} pages={pages} />
        {topic.locked && <p>{t('This topic is locked, so it takes no more replies.')}</p>}
        {!mayReply(topic, reader) ? null : !user ? <p><a href={`/sign-in?next=${encodeURIComponent(q.topicPath(topic))}`}>{t('Sign in')}</a> {t('to reply.')}</p>
          : v && <WriteForm c={c} v={v} id="reply" action={`/t/${topic.id}/reply`} label={comments ? t('Your comment') : t('Your reply')} button={comments ? t('Post comment') : t('Post reply')} place={{ topicId: topic.id }} />}
      </>
    ), written?.problem ? 400 : 200, { page: 'topic', of: comments ? shownBy!.layout : undefined, topic, section, meta: await metaOf({ topic, posts, page, article: comments, above, tags: (tags.get(topic.id) ?? []).map((x) => x.name) }, !user) })
  }

  app.get(`/t/:id${ID}/:slug?`, async (c) => {
    const page = web.pageNumber(c)
    // The same as plain text, for AI services and other programs: with .md after the address, or when they ask for it.
    const text = /\.md$/.test(c.req.path)
    if (text || (!c.var.who.user && /\btext\/markdown\b/.test(c.req.header('accept') ?? ''))) {
      const topic = readByAi(forum) ? await q.findTopic(sql, c.req.param('id')) : null
      const section = topic?.state === 'shown' && openSections(forum).includes(topic.sectionId) ? await q.findSection(sql, { id: topic.sectionId }) : null
      const words = section && (await topicText(forum, topic!, section, page))
      if (words) {
        return c.body(words, 200, {
          'Content-Type': 'text/markdown; charset=utf-8', Vary: 'Accept', Link: `<${forum.config.origin}${q.topicPath(topic!)}${page > 1 ? `?page=${page}` : ''}>; rel="canonical"`,
        })
      }
      if (text) return web.notFound(c)
    }
    const found = await visibleTopic(forum, c, c.req.param('id'))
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

  app.post(`/posts/:id${ID}/save`, async (c) => {
    const { user } = c.var.who
    const found = user && (await visiblePost(forum, c, c.req.param('id')))
    if (!user || !found) return web.notFound(c)
    const f = await web.form(c)
    await setSaved(sql, user.id, found.post.id, f.get('save') === 'yes')
    return c.redirect(f.get('back') === 'saved' ? '/saved' : q.postPath(found.topic, found.post.number), 303)
  })

  // The admin's own pages

  app.get('/p/:slug', async (c) => {
    const page = await findPage(sql, { slug: c.req.param('slug') })
    const draft = page && c.get('draft')?.layouts[`page-${page.id}`]
    if (!page || !(page.published || c.var.who.isAdmin || c.get('draft'))) return web.notFound(c)
    return web.page(c, page.title, <h1 class={page.showTitle ? undefined : 'unseen'}>{page.title}</h1>, 200, { page: 'own', layout: draft ?? page.layout, meta: { path: forum.settings.all.frontPage === `page:${page.id}` && page.published ? '/' : `/p/${page.slug}` } })
  })
}
