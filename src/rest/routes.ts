import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { inLanguage, t } from '../core/i18n.ts'
import { whoOf } from '../core/permissions.ts'
import { mayReply, visiblePost, visibleSection, visibleSections, visibleTopic } from '../forum/access.ts'
import * as q from '../forum/queries.ts'
import { renderBodies } from '../forum/render.ts'
import { search, toQuery } from '../forum/search.ts'
import { tagsOf } from '../forum/tags.ts'
import { createWriting, mayEdit } from '../forum/writing.tsx'
import { findMember, findPerson } from '../members/queries.ts'
import { log } from '../moderation/queries.ts'
import { ID, type App, type C, type Env, type Web } from '../web/context.tsx'
import { version } from '../web/version.ts'
import { findKey } from './keys.tsx'

type Status = 400 | 401 | 403 | 404 | 413 | 422 | 429 | 500
/** Why a request gets no answer. The code is for programs and stays the same; the message is for people. */
class Refused extends Error {
  constructor(readonly status: Status, readonly code: string, message: string) {
    super(message)
  }
}
const gone = () => new Refused(404, 'not_found', 'There is nothing here, or this key can’t see it')

/** The API for other programs, documented in docs/API.md. It follows the same rules as the pages. */
export function apiRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql, config } = forum
  const { origin } = config
  const { check, checkTags } = createWriting(web)

  const answer = (c: Context, err: Refused) => c.json({ error: { code: err.code, message: err.message } }, err.status)
  // No cookie counts here, so pages of other sites may read it too.
  app.use('/api/*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'PATCH'], allowHeaders: ['Authorization', 'Content-Type'], maxAge: 86_400 }))
  app.use('/api/*', bodyLimit({ maxSize: 256 * 1024, onError: (c) => answer(c, new Refused(413, 'too_large', 'That is more than Phurmur accepts at once')) }))
  const handle = (run: (c: C) => Promise<Response>) => async (c: Context<Env>): Promise<Response> => {
    try {
      return await run(c)
    } catch (err) {
      if (err instanceof Refused) return answer(c, err)
      forum.report('api', err)
      return answer(c, new Refused(500, 'failed', 'Something went wrong'))
    }
  }
  /** Finds out who asks, and then runs in their language. */
  const open = (run: (c: C) => Promise<Response>, writes = false) => handle(async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const given = c.req.header('authorization')
    const key = given === undefined ? null : await findKey(sql, /^Bearer (\S+)$/i.exec(given)?.[1] ?? '')
    if (!web.limits.api.take(key ? `key ${key.id}` : web.address(c))) throw new Refused(429, 'too_many', 'Too many requests. Wait a minute')
    const user = key && (await findPerson(sql, key.userId))
    const who = whoOf(forum.permissions, user)
    // A key stops working while its owner may not use the API, and isn't quietly a visitor then. Someone who is suspended still reads.
    const may = user && forum.permissions.can(forum.permissions.groupsOf(user.groups), 'api.use')
    if (given !== undefined && !may) throw new Refused(401, 'bad_key', 'This key doesn’t work')
    if (writes && !key?.canWrite) throw new Refused(key ? 403 : 401, 'read_only', key ? 'This key only reads' : 'Writing needs a key')
    c.set('who', who)
    return inLanguage(user?.language, () => run(c))
  })

  const section = (s: q.Section) => ({ id: s.id, parentId: s.parentId, name: s.name, description: s.description, url: `${origin}/s/${s.slug}` })
  const topics = async (list: q.Topic[]) => {
    const tags = await tagsOf(sql, list.map((x) => x.id))
    return list.map((x) => ({
      id: x.id, sectionId: x.sectionId, title: x.title, author: x.author, state: x.state, pinned: x.pinned, locked: x.locked, replies: x.replyCount,
      tags: (tags.get(x.id) ?? []).map((g) => g.name), createdAt: x.createdAt, lastPostAt: x.lastPostAt, url: origin + q.topicPath(x),
    }))
  }
  const posts = async (topic: q.Topic, list: q.Post[]) => {
    const html = await renderBodies(sql, list.map((p) => p.body))
    return list.map((p, i) => ({
      id: p.id, topicId: p.topicId, number: p.number, author: p.author, state: p.number === 1 ? topic.state : p.state,
      markdown: p.body, html: html[i], createdAt: p.createdAt, editedAt: p.editedAt, url: origin + q.postPath(topic, p.number),
    }))
  }
  const fields = async (c: C): Promise<Record<string, unknown>> => {
    const body: unknown = await c.req.json().catch(() => null)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Refused(400, 'bad_request', 'Send a JSON object')
    return body as Record<string, unknown>
  }
  const text = (from: Record<string, unknown>, name: string): string => {
    const value = from[name]
    if (typeof value !== 'string') throw new Refused(400, 'bad_request', `“${name}” must be a text`)
    return value.replaceAll('\r\n', '\n').replaceAll('\0', '').trim()
  }
  const line = (value: string) => value.replace(/\s+/g, ' ')
  const allowed = (problem: string | undefined) => {
    if (problem) throw new Refused(422, 'refused', problem)
  }
  const tagsFrom = async (c: C, sectionId: string, value: unknown, before?: string[]) => {
    if (!Array.isArray(value) || !value.every((x) => typeof x === 'string' && !x.includes(','))) throw new Refused(400, 'bad_request', '“tags” must be a list of texts')
    const tags = await checkTags(c, sectionId, value.join(','), before)
    allowed(tags.problem)
    return tags.names
  }

  app.get('/api/v1', open(async (c) => c.json({ name: forum.settings.all.name, url: origin, software: 'Phurmur', version, member: c.var.who.user?.username ?? null })))

  app.get('/api/v1/sections', open(async (c) => c.json({ sections: (await visibleSections(forum, c)).map((s) => ({ ...section(s), topics: s.topics, posts: s.posts })) })))

  app.get(`/api/v1/sections/:id${ID}/topics`, open(async (c) => {
    const s = await visibleSection(forum, c, { id: c.req.param('id')! })
    if (!s) throw gone()
    const page = web.pageNumber(c)
    const { user, can } = c.var.who
    const { topics: list, total } = await q.listTopics(sql, s.id, page, { id: user?.id ?? null, moderator: !!user && can('moderate', s.id) })
    return c.json({ topics: await topics(list), page, pages: q.pageOf(total) })
  }))
  app.get('/api/v1/topics', open(async (c) => {
    const page = web.pageNumber(c)
    const order = c.req.query('order') ?? 'active'
    if (order !== 'active' && order !== 'new') throw new Refused(400, 'bad_request', '“order” is active or new')
    const found = await q.findTopics(sql, { sections: web.viewable(c), order, limit: q.PAGE_SIZE + 1, offset: (page - 1) * q.PAGE_SIZE, readerId: c.var.who.user?.id })
    return c.json({ topics: await topics(found.slice(0, q.PAGE_SIZE)), page, more: found.length > q.PAGE_SIZE })
  }))
  app.get(`/api/v1/topics/:id${ID}`, open(async (c) => {
    const found = await visibleTopic(forum, c, c.req.param('id')!)
    if (!found) throw gone()
    return c.json({ topic: (await topics([found.topic]))[0] })
  }))
  app.get(`/api/v1/topics/:id${ID}/posts`, open(async (c) => {
    const found = await visibleTopic(forum, c, c.req.param('id')!)
    if (!found) throw gone()
    const page = web.pageNumber(c)
    const { topic, reader } = found
    return c.json({ posts: await posts(topic, await q.listPosts(sql, topic.id, page, reader)), page, pages: q.pageOf(await q.lastNumber(sql, topic.id, reader)) })
  }))
  app.get(`/api/v1/posts/:id${ID}`, open(async (c) => {
    const found = await visiblePost(forum, c, c.req.param('id')!)
    if (!found) throw gone()
    return c.json({ post: (await posts(found.topic, [found.post]))[0] })
  }))
  app.get('/api/v1/members/:name', open(async (c) => {
    const member = await findMember(sql, { username: c.req.param('name')! })
    if (!member) throw gone()
    const { username, avatar, createdAt } = member
    return c.json({ member: { username, avatar: avatar && origin + avatar, createdAt, url: `${origin}/u/${encodeURIComponent(username)}` } })
  }))
  app.get('/api/v1/search', open(async (c) => {
    const query = toQuery(c.req.query('q') ?? '')
    if (!query) throw new Refused(400, 'bad_request', 'Say in “q” what to look for')
    if (!web.limits.search.take(c.var.who.user?.id ?? web.address(c))) throw new Refused(429, 'too_many', 'Too many searches. Wait a minute')
    const page = web.pageNumber(c)
    const { results, more } = await search(sql, { query, sections: web.viewable(c), readerId: c.var.who.user?.id, newest: c.req.query('order') === 'new', page })
    return c.json({
      results: results.map((r) => ({
        postId: r.id, topicId: r.topicId, number: r.number, title: r.title, section: r.section, author: r.author, createdAt: r.createdAt,
        excerpt: r.excerpt.replace(/[\u0002\u0003\u200b]/g, ''), url: origin + q.postPath({ id: r.topicId, title: r.title }, r.number),
      })),
      page, more,
    })
  }))

  // Writing. 202 means that a moderator looks at it first.

  const mayWrite = (yes: boolean) => {
    if (!yes) throw new Refused(403, 'not_allowed', t('Your account doesn’t have permission for this.'))
  }
  app.post(`/api/v1/sections/:id${ID}/topics`, open(async (c) => {
    const s = await visibleSection(forum, c, { id: c.req.param('id')! })
    if (!s) throw gone()
    const { user, can } = c.var.who
    mayWrite(can('topic.create', s.id))
    const f = await fields(c)
    const [title, body] = [line(text(f, 'title')), text(f, 'markdown')]
    const tags = f.tags === undefined ? [] : await tagsFrom(c, s.id, f.tags)
    const { problem, hold } = await check(c, { sectionId: s.id, title, body, postId: null })
    allowed(problem)
    const topic = await forum.createTopic({ sectionId: s.id, authorId: user!.id, title, body, tags, hold })
    return c.json({ topic: (await topics([topic]))[0] }, hold ? 202 : 201)
  }, true))
  app.post(`/api/v1/topics/:id${ID}/posts`, open(async (c) => {
    const found = await visibleTopic(forum, c, c.req.param('id')!)
    if (!found) throw gone()
    const { topic, section: s, reader } = found
    const { user, can } = c.var.who
    mayWrite(can('reply.create', s.id) && mayReply(topic, reader))
    const body = text(await fields(c), 'markdown')
    const { problem, hold } = await check(c, { sectionId: s.id, title: null, body, postId: null })
    allowed(problem)
    const post = await forum.createReply({ topicId: topic.id, authorId: user!.id, body, hold })
    if (!post) throw gone()
    return c.json({ post: (await posts(topic, [post]))[0] }, hold ? 202 : 201)
  }, true))
  app.patch(`/api/v1/posts/:id${ID}`, open(async (c) => {
    const found = await visiblePost(forum, c, c.req.param('id')!)
    if (!found) throw gone()
    const { topic, section: s, post, reader } = found
    const { user } = c.var.who
    mayWrite(!user!.suspended && mayEdit(c.var.who, found))
    const f = await fields(c)
    const first = post.number === 1
    if (!first && (f.title !== undefined || f.tags !== undefined)) throw new Refused(400, 'bad_request', 'Only the first post of a topic has a title and tags')
    const title = !first ? null : f.title === undefined ? topic.title : line(text(f, 'title'))
    const body = f.markdown === undefined ? post.body : text(f, 'markdown')
    const before = ((await tagsOf(sql, [topic.id])).get(topic.id) ?? []).map((x) => x.name)
    const tags = f.tags === undefined ? undefined : await tagsFrom(c, s.id, f.tags, before)
    const { problem, hold } = await check(c, { sectionId: s.id, title, body, postId: post.id })
    allowed(problem)
    if (hold && topic.state === 'shown' && post.state === 'shown') allowed(t('A moderator has to look at a change like this. Write it as a new reply instead.'))
    await forum.editPost(user!.id, post, { title, body, tags })
    if (reader.moderator && post.authorId !== user!.id) {
      await log(sql, { actorId: user!.id, action: 'edit', subject: topic.title, sectionId: s.id, topicId: topic.id, postId: post.id, userId: post.authorId })
    }
    const now = await visiblePost(forum, c, post.id)
    if (!now) throw gone()
    return c.json({ post: (await posts(now.topic, [now.post]))[0] })
  }, true))

  app.all('/api/*', handle(async () => { throw gone() }))
}
