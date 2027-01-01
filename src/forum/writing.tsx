import type { Child } from 'hono/jsx'
import { raw } from 'hono/html'
import { t } from '../core/i18n.ts'
import { quote } from '../core/markdown.ts'
import { checkPost } from '../moderation/check.ts'
import { log, setState } from '../moderation/queries.ts'
import { ID, type App, type C, type Web, type Who } from '../web/context.tsx'
import { Icon } from '../web/icons.tsx'
import { Author, Field, Problem, Time } from '../web/parts.tsx'
import { version } from '../web/version.ts'
import { type Found, visiblePost, visibleSection, visibleTopic } from './access.ts'
import { dropDraft, findDraft, listDrafts, saveDraft, type Place } from './drafts.ts'
import { Crumbs, Tags } from './parts.tsx'
import * as q from './queries.ts'
import { renderBodies } from './render.ts'
import { readTags, tagsOf, unknownTags } from './tags.ts'
import { writeTexts } from './texts.ts'

export const MAX_BODY = 20_000
const MAX_TITLE = 150
const MAX_TAG_TEXT = 300

/** What a form for writing shows: the text so far, and what came of the button that was pressed. */
export type Written = { title?: string; tags?: string; body: string; problem?: string; notice?: Child; preview?: string }

export const mayReply = (topic: q.Topic, reader: q.Reader) => reader.moderator || (topic.state === 'shown' && !topic.locked)
const isOwn = ({ user, can }: Who, { topic, post, section }: Found & { post: q.Post }) =>
  !!user && post.authorId === user.id && !topic.locked && can(post.number === 1 ? 'topic.create' : 'reply.create', section.id)
export const mayEdit = (who: Who, found: Found & { post: q.Post }) => found.reader.moderator || isOwn(who, found)
/** Your own reply, or your own topic while nobody has replied. */
export const mayWithdraw = (who: Who, found: Found & { post: q.Post }) => isOwn(who, found)
  && (found.post.number === 1 ? found.topic.replyCount === 0 && found.topic.state !== 'hidden' : found.post.state !== 'hidden')

/** Answering a post, and changing your own. Deleting is in the menu, out of the way. */
export const WriterTools = ({ found, who, page }: { found: Found & { post: q.Post }; who: Who; page: number }) => {
  const { post, topic, reader, section } = found
  const shown = topic.state === 'shown' && post.state === 'shown'
  return (
    <>
      {mayEdit(who, found) && <a href={`/posts/${post.id}/edit`}>{t('Edit')}</a>}
      {shown && who.user && mayReply(topic, reader) && who.can('reply.create', section.id) && (
        <a href={`${q.topicPath(topic)}?${page > 1 ? `page=${page}&` : ''}quote=${post.id}#reply`} rel="nofollow" data-quote={post.id}><Icon name="quote" />{t('Quote')}</a>
      )}
    </>
  )
}

const quoteOf = (post: q.Post) => quote(t('{name} wrote:', { name: post.author ?? t('Deleted member') }), post.id, post.body)

/** What the pages where people write have in common. */
export function createWriting(web: Web) {
  const { forum } = web
  const { sql } = forum

  const mayNot = (c: C) => web.message(c, 403, t('You can’t write here'), t('Your account doesn’t have permission for this.'))

  /** Why a post can't be saved, or why it has to wait for a moderator. */
  async function check(c: C, post: { sectionId: string; title: string | null; body: string; postId: string | null }): Promise<{ problem?: string; hold?: string }> {
    const { user, can } = c.var.who
    const { id } = user!
    if (post.title !== null && (!post.title || post.title.length > MAX_TITLE)) return { problem: t('Give the topic a title of at most 150 characters.') }
    if (!post.body || post.body.length > MAX_BODY) return { problem: t('Write a message of at most 20,000 characters.') }
    if (!web.limits.post.take(id)) return { problem: t('You are posting very quickly. Wait a minute and try again.') }
    const input = { memberId: id, ...post }
    // Moderators don't have to approve each other.
    const moderator = can('moderate', post.sectionId)
    const own = moderator ? {} : await checkPost(forum, input)
    if (own.problem) return own
    const theirs = await forum.ext.checkPost(input)
    return { problem: theirs.problem, hold: moderator ? undefined : (own.hold ?? theirs.hold) }
  }

  /** The tags someone wrote with a topic, or why they can't be used. */
  async function checkTags(c: C, sectionId: string, text: string, before: string[] = []): Promise<{ names: string[]; problem?: string }> {
    const read = readTags(text)
    if (read.problem || c.var.who.can('tag.create', sectionId)) return read
    const unknown = (await unknownTags(sql, read.names)).filter((x) => !before.includes(x))
    return unknown.length ? { names: [], problem: t('You can only use tags that exist already. These don’t: {tags}', { tags: unknown.join(', ') }) } : read
  }

  /** Stores an image and answers with the Markdown that shows it. */
  async function addImage(c: C, file: File | null): Promise<string> {
    const { user, can } = c.var.who
    if (!user || !can('image.upload')) throw new Error(t('You can’t add images here.'))
    if (!file?.size) throw new Error(t('Choose an image first.'))
    if (!web.limits.upload.take(user.id)) throw new Error(t('You have added many images. Wait an hour and try again.'))
    const name = await forum.uploads.add(user.id, new Uint8Array(await file.arrayBuffer()))
    const alt = file.name.replace(/\.\w+$/, '').replace(/[^\p{L}\p{N}_.-]+/gu, ' ').trim().slice(0, 80)
    return `![${alt || t('Image')}](/uploads/${name})`
  }

  /** Stores any file, and answers with the Markdown that shows an image or links to another file. */
  async function addFile(c: C, file: File | null): Promise<string> {
    const { user, can } = c.var.who
    if (file && (/^image\/(png|jpeg|webp|gif)$/.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name))) return addImage(c, file)
    if (!user || !can('file.upload')) throw new Error(t('You can’t add files here.'))
    if (!file?.size) throw new Error(t('Choose a file first.'))
    if (!web.limits.upload.take(user.id)) throw new Error(t('You have added many files. Wait an hour and try again.'))
    const { fileTypes: types, fileMb: mb } = forum.settings.all
    return forum.uploads.addFile(user.id, new Uint8Array(await file.arrayBuffer()), file.name, { types, mb })
  }

  /** Does what the other buttons of the form say. Null when the text should be published. */
  async function handle(c: C, f: Awaited<ReturnType<Web['form']>>, text: { title?: string; tags?: string; body: string }, place: Place | null): Promise<Written | null> {
    const userId = c.var.who.user!.id
    const action = f.get('action')
    switch (action) {
      case 'preview': {
        const body = text.body.slice(0, MAX_BODY)
        return { ...text, preview: (await renderBodies(sql, [body], { cards: await forum.previews.cards([body]) }))[0] }
      }
      case 'image': case 'file': try {
        const added = action === 'image' ? await addImage(c, f.file('image')) : await addFile(c, f.file('file'))
        return { ...text, body: `${text.body}${text.body && '\n\n'}${added}\n\n` }
      } catch (err) {
        return { ...text, problem: (err as Error).message }
      }
      case 'draft':
        if (!place) return null
        if (text.body.length > MAX_BODY || (text.title ?? '').length > MAX_TITLE || (text.tags ?? '').length > MAX_TAG_TEXT) return { ...text, problem: t('Write a message of at most 20,000 characters.') }
        await saveDraft(sql, userId, place, { title: text.title ?? '', tags: text.tags, body: text.body })
        return { ...text, notice: t('Draft saved. It is here when you come back.') }
      case 'discard':
        if (place) await dropDraft(sql, userId, place)
        return { title: text.title === undefined ? undefined : '', tags: '', body: '' }
      default: return null
    }
  }

  /** The text to start with: a draft, and below it what should be quoted. */
  async function startText(c: C, place: Place, quoted?: { post: q.Post } | null): Promise<Written> {
    const draft = await findDraft(sql, c.var.who.user!.id, place)
    const start: Written = draft
      ? { title: draft.title, tags: draft.tags, body: draft.body, notice: <>{t('This is your draft from')} <Time at={draft.updatedAt} />.</> } : { body: '' }
    if (!quoted) return start
    return { ...start, body: `${start.body}${start.body && '\n\n'}${quoteOf(quoted.post)}` }
  }

  /** The form. Publishing is the first button, because Enter in the title presses that one. */
  const WriteForm = ({ c, v, label, button, place, action, title, id, head }: {
    c: C; v: Written; label: string; button: string; place: Place | null; action?: string; title?: boolean; id?: string
    /** Fields above the text. */
    head?: Child
  }) => {
    const [images, files] = [c.var.who.can('image.upload'), c.var.who.can('file.upload') && forum.settings.all.fileTypes.length > 0]
    return (
      <>
        {v.preview !== undefined && (
          <section class="post preview" aria-label={t('Preview')}>
            <header><span>{t('Preview')}</span></header>
            {title && v.title && <h2>{v.title}</h2>}
            {v.tags && <Tags tags={readTags(v.tags).names.map((name) => ({ name }))} />}
            <div class="body">{raw(v.preview)}</div>
          </section>
        )}
        <form method="post" action={action} enctype="multipart/form-data" class="stack write" id={id}
          data-draft={place ? (place.topicId ? `topic=${place.topicId}` : `section=${place.sectionId}`) : undefined}
          data-images={images ? 'yes' : undefined} data-files={files ? 'yes' : undefined}>
          <Problem text={v.problem} />
          {v.notice && <p class="notice" role="status">{v.notice}</p>}
          {head}
          {title && <Field name="title" label={t('Title')} value={v.title} required maxlength={MAX_TITLE} />}
          {title && (
            <>
              <Field name="tags" label={t('Tags')} value={v.tags} maxlength={MAX_TAG_TEXT} autocomplete="off" help={t('Up to five words others can find the topic by, with commas between them.')} />
              <div class="tag-choices" data-choices="tags"></div>
            </>
          )}
          <label for="body">{label}</label>
          <div class={title ? 'composer tall' : 'composer'}>
            <textarea id="body" name="body" rows={title ? 10 : 5} required maxlength={MAX_BODY} aria-describedby="body-help" placeholder={t('Write here. Type @ to mention someone.')}>{v.body}</textarea>
            {/* The main button is first, because Enter in the title presses the first one. It is shown last. */}
            <div class="composer-foot">
              <button>{button}</button>
              <button class="quiet plain-only" name="action" value="preview" formnovalidate>{t('Preview')}</button>
              {place && <button class="quiet" name="action" value="draft" formnovalidate>{t('Save draft')}</button>}
              {v.notice && place && <button class="link" name="action" value="discard" formnovalidate>{t('Start over')}</button>}
              <span class="meta" role="status" data-status></span>
            </div>
          </div>
          <p id="body-help" class="meta">{t('You can use Markdown: **bold**, `code`, > quote, and lists. Write @name to mention someone.')}</p>
          {images && (
            <div class="row uploads">
              <label for="image">{t('Image')}</label>
              <input id="image" name="image" type="file" accept="image/png,image/jpeg,image/webp,image/gif" />
              <button class="quiet" name="action" value="image" formnovalidate>{t('Add image')}</button>
            </div>
          )}
          {files && (
            <div class="row uploads">
              <label for="file">{t('File')}</label>
              <input id="file" name="file" type="file" accept={forum.settings.all.fileTypes.map((x) => `.${x}`).join(',')} />
              <button class="quiet" name="action" value="file" formnovalidate>{t('Add file')}</button>
            </div>
          )}
        </form>
        <script type="application/json" id="write-texts">{raw(JSON.stringify(writeTexts()).replaceAll('<', '\\u003c'))}</script>
        <script type="module" src={`/write.js?v=${version}`}></script>
        <script type="module" src={`/editor.js?v=${version}`}></script>
      </>
    )
  }
  return { mayNot, check, checkTags, addFile, handle, startText, WriteForm }
}
export type Writing = ReturnType<typeof createWriting>

export function writingRoutes(app: App, web: Web, { mayNot, check, checkTags, addFile, handle, startText, WriteForm }: Writing, crumbHome: () => string) {
  const { forum } = web
  const { sql } = forum

  // A new topic

  const newTopicPage = (c: C, section: q.Section, v: Written) => web.page(c, t('New topic'), (
    <>
      <Crumbs home={crumbHome()} sections={[section]} />
      <h1>{t('New topic')}</h1>
      <WriteForm c={c} v={v} title label={t('Message')} button={t('Post topic')} place={{ sectionId: section.id }} />
    </>
  ), v.problem ? 400 : 200)
  app.get('/s/:slug/new', async (c) => {
    if (!c.var.who.user) return web.toSignIn(c)
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    if (!section) return web.notFound(c)
    return c.var.who.can('topic.create', section.id) ? newTopicPage(c, section, await startText(c, { sectionId: section.id })) : mayNot(c)
  })
  app.post('/s/:slug/new', async (c) => {
    const { user, can } = c.var.who
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    if (!section) return web.notFound(c)
    if (!user || !can('topic.create', section.id)) return mayNot(c)
    const f = await web.form(c)
    const text = { title: f.get('title').replace(/\s+/g, ' '), tags: f.get('tags'), body: f.get('body') }
    const place = { sectionId: section.id }
    const other = await handle(c, f, text, place)
    if (other) return newTopicPage(c, section, other)
    const tags = await checkTags(c, section.id, text.tags)
    if (tags.problem) return newTopicPage(c, section, { ...text, problem: tags.problem })
    const { problem, hold } = await check(c, { ...place, title: text.title, body: text.body, postId: null })
    if (problem) return newTopicPage(c, section, { ...text, problem })
    const topic = await forum.createTopic({ ...place, authorId: user.id, hold, ...text, tags: tags.names })
    await dropDraft(sql, user.id, place)
    return c.redirect(q.topicPath(topic), 303)
  })

  // Changing what you wrote

  const findEditable = async (c: C) => {
    const found = await visiblePost(forum, c, c.req.param('id')!)
    return found && mayEdit(c.var.who, found) ? found : null
  }
  type Editable = NonNullable<Awaited<ReturnType<typeof findEditable>>>
  const editPage = (c: C, { topic, post, section }: Editable, v: Written) => web.page(c, t('Edit'), (
    <>
      <Crumbs home={crumbHome()} sections={[section]} />
      <h1>{post.number === 1 ? t('Edit topic') : t('Edit reply')}</h1>
      <p class="meta"><a href={q.postPath(topic, post.number)}>{t('Back to the topic')}</a></p>
      <WriteForm c={c} v={v} title={post.number === 1} label={t('Message')} button={t('Save')} place={null} />
    </>
  ), v.problem ? 400 : 200)
  app.get(`/posts/:id${ID}/edit`, async (c) => {
    const found = await findEditable(c)
    if (!found) return web.notFound(c)
    const tags = (await tagsOf(sql, [found.topic.id])).get(found.topic.id) ?? []
    return editPage(c, found, { title: found.topic.title, tags: tags.map((x) => x.name).join(', '), body: found.post.body })
  })
  app.post(`/posts/:id${ID}/edit`, async (c) => {
    const found = await findEditable(c)
    if (!found) return web.notFound(c)
    const { topic, post, section, reader } = found
    const userId = c.var.who.user!.id
    const f = await web.form(c)
    const title = post.number === 1 ? f.get('title').replace(/\s+/g, ' ') : null
    const text = { title: title ?? undefined, tags: f.get('tags'), body: f.get('body') }
    const other = await handle(c, f, text, null)
    if (other) return editPage(c, found, other)
    const before = (await tagsOf(sql, [topic.id])).get(topic.id) ?? []
    const tags = post.number === 1 && f.has('tags') ? await checkTags(c, section.id, text.tags, before.map((x) => x.name)) : undefined
    if (tags?.problem) return editPage(c, found, { ...text, problem: tags.problem })
    const { problem, hold } = await check(c, { sectionId: section.id, title, body: text.body, postId: post.id })
    // Hiding the whole post until someone has looked would also hide the replies to a topic.
    const held = hold && topic.state === 'shown' && post.state === 'shown' ? t('A moderator has to look at a change like this. Write it as a new reply instead.') : undefined
    if (problem ?? held) return editPage(c, found, { ...text, problem: problem ?? held })
    await forum.editPost(userId, post, { title, body: text.body, tags: tags?.names })
    if (reader.moderator && post.authorId !== userId) {
      await log(sql, { actorId: userId, action: 'edit', subject: topic.title, sectionId: section.id, topicId: topic.id, postId: post.id, userId: post.authorId })
    }
    return c.redirect(`/posts/${post.id}`, 303)
  })
  app.get(`/posts/:id${ID}/history`, async (c) => {
    const found = await visiblePost(forum, c, c.req.param('id'))
    if (!found?.reader.moderator) return web.notFound(c)
    const edits = await q.listEdits(sql, found.post.id)
    const bodies = await renderBodies(sql, edits.map((e) => e.body))
    return web.page(c, t('Earlier versions'), (
      <>
        <h1>{t('Earlier versions')}</h1>
        <p><a href={q.postPath(found.topic, found.post.number)}>{t('Back to the topic')}</a></p>
        {edits.map((e, i) => (
          <article class="post">
            <header><span>{t('Replaced by')} <Author name={e.editor} /></span><span class="meta"><Time at={e.at} /></span></header>
            {e.title !== null && <h2>{e.title}</h2>}
            <div class="body">{raw(bodies[i]!)}</div>
          </article>
        ))}
        {!edits.length && <p>{t('None yet.')}</p>}
      </>
    ))
  })

  app.on(['GET', 'POST'], `/posts/:id${ID}/withdraw`, async (c) => {
    const found = await visiblePost(forum, c, c.req.param('id'))
    if (!found || !mayWithdraw(c.var.who, found)) return web.notFound(c)
    const { topic, post, section } = found
    if (c.req.method === 'POST') {
      await setState(sql, c.var.who.user!.id, topic, post, 'hidden', 'withdraw')
      return c.redirect(post.number === 1 ? `/s/${section.slug}` : q.topicPath(topic), 303)
    }
    const title = post.number === 1 ? t('Delete your topic') : t('Delete your reply')
    return web.page(c, title, (
      <>
        <h1>{title}</h1>
        <p>{t('Nobody but the moderators can see it afterwards. You can’t undo this yourself.')}</p>
        <form method="post" class="row"><button class="button">{t('Delete')}</button> <a href={q.postPath(topic, post.number)}>{t('Cancel')}</a></form>
      </>
    ))
  })

  app.get(`/posts/:id${ID}/quote`, async (c) => {
    const found = await visiblePost(forum, c, c.req.param('id'))
    return found ? c.json({ markdown: quoteOf(found.post) }) : c.json({ problem: t('Page not found') }, 404)
  })

  // Files and drafts from public/write.js, which does the same as the buttons without leaving the page

  app.post('/uploads', async (c) => {
    try {
      return c.json({ markdown: await addFile(c, (await web.form(c)).file('file')) })
    } catch (err) {
      return c.json({ problem: (err as Error).message }, 400)
    }
  })
  app.post('/drafts', async (c) => {
    const { user, can } = c.var.who
    const f = await web.form(c)
    const id = (key: string) => (/^[1-9]\d{0,17}$/.test(f.get(key)) ? f.get(key) : null)
    const [topicId, sectionId] = [id('topic'), id('section')]
    const topic = topicId ? await visibleTopic(forum, c, topicId) : null
    const section = sectionId ? await visibleSection(forum, c, { id: sectionId }) : null
    const place = topic && can('reply.create', topic.section.id) ? { topicId: topic.topic.id } : section && can('topic.create', section.id) ? { sectionId: section.id } : null
    if (!user || !place || f.get('body').length > MAX_BODY || f.get('title').length > MAX_TITLE || f.get('tags').length > MAX_TAG_TEXT) return c.json({ problem: t('That didn’t work. Try again.') }, 400)
    await saveDraft(sql, user.id, place, f.values('title', 'tags', 'body'))
    return c.json({ saved: true })
  })
  app.get('/drafts', async (c) => {
    const { user, can } = c.var.who
    if (!user) return web.toSignIn(c)
    const drafts = await listDrafts(sql, user.id, forum.permissions.sections.filter((id) => can('section.view', id)))
    return web.page(c, t('Drafts'), (
      <>
        <h1>{t('Drafts')}</h1>
        {drafts.length ? (
          <ul class="list">
            {drafts.map((d) => (
              <li>
                <div>
                  <h2>{d.topicId
                    ? <a href={`/t/${d.topicId}#reply`}>{t('Reply in “{title}”', { title: d.topic! })}</a>
                    : <a href={`/s/${d.slug}/new`}>{d.title || t('New topic in {section}', { section: d.section })}</a>}</h2>
                  <p class="meta">{d.body.slice(0, 200)}</p>
                </div>
                <p class="meta"><Time at={d.updatedAt} /></p>
              </li>
            ))}
          </ul>
        ) : <p>{t('You have no drafts.')}</p>}
      </>
    ))
  })
}
