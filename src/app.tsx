import { readFileSync } from 'node:fs'
import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { csrf } from 'hono/csrf'
import { html } from 'hono/html'
import { HTTPException } from 'hono/http-exception'
import type { Child } from 'hono/jsx'
import { secureHeaders } from 'hono/secure-headers'
import { createSession, endSession, findSession, sameSecret, SESSION_DAYS, signIn, type User } from './auth.ts'
import type { Config } from './config.ts'
import type { Sql } from './db.ts'
import * as forum from './forum.ts'
import { createLimiter } from './limit.ts'
import { AdminPage, SetupPage, SignInPage } from './pages/account.tsx'
import { HomePage, MessagePage, NewTopicPage, SectionPage, TopicPage } from './pages/forum.tsx'
import type { View } from './pages/layout.tsx'
import { getSettings, isColour, parseLinks, saveSettings, textOn } from './settings.ts'
import { completeSetup, hasUsers } from './setup.ts'

type Env = { Variables: { user: User | null } }
type Deps = { config: Config; sql: Sql; setupCode: string }

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const version = (JSON.parse(read('package.json')) as { version: string }).version
const css = read('public/style.css')

const ID = '{[1-9][0-9]{0,17}}'
const MAX_BODY = 20_000

export function createApp({ config, sql, setupCode }: Deps) {
  const app = new Hono<Env>()
  const https = config.origin.startsWith('https:')
  const cookie = https ? '__Host-session' : 'session'
  const cookieOptions = { path: '/', httpOnly: true, secure: https, sameSite: 'Lax' } as const

  const signInLimit = createLimiter(10, 15 * 60_000)
  const setupLimit = createLimiter(10, 15 * 60_000)
  const postLimit = createLimiter(10, 60_000)

  // Set once and never unset, so the check stops costing a query.
  let ready = false
  const isReady = async () => (ready ||= await hasUsers(sql))

  const address = (c: Context) => {
    // The last entry is the one our own proxy added. Earlier ones can be made up.
    const forwarded = config.trustProxy && c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
    return forwarded || getConnInfo(c).remote.address || 'unknown'
  }

  const view = async (c: Context<Env>): Promise<View> => ({
    settings: await getSettings(sql),
    user: c.get('user') ?? null,
    path: c.req.method === 'GET' ? c.req.path : '/',
    version,
  })
  const page = (c: Context<Env>, content: Child, status: 200 | 400 | 401 | 403 | 404 | 413 | 429 | 500 = 200) =>
    c.html(html`<!doctype html>${content}`, status)
  const message = async (c: Context<Env>, status: 400 | 403 | 404 | 413 | 429 | 500, title: string, text: string) =>
    page(c, <MessagePage view={await view(c)} title={title} text={text} />, status)
  const notFound = (c: Context<Env>) => message(c, 404, 'Page not found', 'It may have been moved or removed.')

  /** Text fields of the form, trimmed. Passwords must be read with keep. */
  const form = async (c: Context) => {
    const data = await c.req.parseBody()
    const text = (key: string) => (typeof data[key] === 'string' ? data[key].replaceAll('\r\n', '\n') : '')
    return { get: (key: string) => text(key).replaceAll('\0', '').trim(), keep: text }
  }

  const pageNumber = (c: Context) => {
    const n = Number(c.req.query('page') ?? 1)
    return Number.isInteger(n) && n > 0 ? n : 1
  }

  /** Only paths on this forum, so a sign-in link can't send people elsewhere. */
  const localPath = (next: string) => {
    if (!next.startsWith('/') || !URL.canParse(next, config.origin)) return '/'
    const url = new URL(next, config.origin)
    return url.origin === config.origin ? url.pathname + url.search : '/'
  }

  const startSession = async (c: Context, userId: string) =>
    setCookie(c, cookie, await createSession(sql, userId), { ...cookieOptions, maxAge: SESSION_DAYS * 86_400 })

  app.get('/healthz', async (c) => {
    await sql`SELECT 1`
    return c.text('ok')
  })

  app.use(secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"], styleSrc: ["'self'"], imgSrc: ["'self'"],
      formAction: ["'self'"], baseUri: ["'none'"], frameAncestors: ["'none'"],
    },
    // The default also covers subdomains, which may belong to other services.
    strictTransportSecurity: 'max-age=15552000',
    referrerPolicy: 'same-origin',
  }))

  app.get('/style.css', (c) => {
    c.header('Cache-Control', 'public, max-age=86400')
    return c.body(css, 200, { 'Content-Type': 'text/css; charset=utf-8' })
  })
  app.get('/brand.css', async (c) => {
    const { accent } = await getSettings(sql)
    c.header('Cache-Control', 'public, max-age=300')
    return c.body(`:root{--accent:${accent};--on-accent:${textOn(accent)}}\n`, 200, {
      'Content-Type': 'text/css; charset=utf-8',
    })
  })

  app.use(csrf({ origin: config.origin }))
  app.use(bodyLimit({
    maxSize: 256 * 1024,
    onError: (c) => message(c as Context<Env>, 413, 'Too large', 'That is more than Phurmur accepts at once.') as Promise<Response>,
  }))
  app.use(async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    const token = getCookie(c, cookie)
    c.set('user', token ? await findSession(sql, token) : null)
    if (c.req.path !== '/setup' && !(await isReady())) return c.redirect('/setup')
    await next()
  })

  // Setting up

  app.get('/setup', async (c) => {
    if (await isReady()) return notFound(c)
    return page(c, <SetupPage view={await view(c)} />)
  })
  app.post('/setup', async (c) => {
    if (await isReady()) return notFound(c)
    if (!setupLimit.take(address(c))) return message(c, 429, 'Too many attempts', 'Wait 15 minutes and try again.')
    const f = await form(c)
    const values = Object.fromEntries(['code', 'forumName', 'username', 'email'].map((k) => [k, f.get(k)])) as
      Record<'code' | 'forumName' | 'username' | 'email', string>
    const password = f.keep('password')
    const problem = !sameSecret(values.code, setupCode) ? 'The setup code is wrong. Use the newest one in the log.'
      : !values.forumName || values.forumName.length > 60 ? 'Give the forum a name of at most 60 characters.'
      : !/^[\p{L}\p{N}_-]{2,30}$/u.test(values.username) ? 'A username is 2 to 30 letters, numbers, - or _.'
      : values.email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(values.email) ? 'That email address doesn’t look right.'
      : password.length < 12 || password.length > 200 ? 'The password must have between 12 and 200 characters.'
      : undefined
    if (problem) return page(c, <SetupPage view={await view(c)} values={values} problem={problem} />, 400)
    const id = await completeSetup(sql, { ...values, password })
    if (!id) return notFound(c)
    await startSession(c, id)
    return c.redirect('/', 303)
  })

  // Signing in

  app.get('/sign-in', async (c) => {
    const next = localPath(c.req.query('next') ?? '/')
    if (c.get('user')) return c.redirect(next)
    return page(c, <SignInPage view={await view(c)} next={next} />)
  })
  app.post('/sign-in', async (c) => {
    const f = await form(c)
    const next = localPath(f.get('next'))
    const name = f.get('name')
    const from = address(c)
    if (!signInLimit.take(from)) return message(c, 429, 'Too many attempts', 'Wait 15 minutes and try again.')
    const password = f.keep('password')
    const user = password.length <= 200 ? await signIn(sql, name, password) : null
    if (!user) {
      return page(c, <SignInPage view={await view(c)} next={next} name={name} problem="Wrong name or password." />, 401)
    }
    signInLimit.clear(from)
    const old = getCookie(c, cookie)
    if (old) await endSession(sql, old)
    await startSession(c, user.id)
    return c.redirect(next, 303)
  })
  app.post('/sign-out', async (c) => {
    const token = getCookie(c, cookie)
    if (token) await endSession(sql, token)
    deleteCookie(c, cookie, cookieOptions)
    return c.redirect('/', 303)
  })

  // Reading and writing

  app.get('/', async (c) => page(c, <HomePage view={await view(c)} sections={await forum.listSections(sql)} />))

  app.get('/s/:slug', async (c) => {
    const section = await forum.findSection(sql, c.req.param('slug'))
    const n = pageNumber(c)
    if (!section || n > forum.pageCount(section.topics)) return notFound(c)
    const topics = await forum.listTopics(sql, section.id, n)
    return page(c, <SectionPage view={await view(c)} section={section} topics={topics} page={n} />)
  })

  app.get('/s/:slug/new', async (c) => {
    if (!c.get('user')) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`)
    const section = await forum.findSection(sql, c.req.param('slug'))
    if (!section) return notFound(c)
    return page(c, <NewTopicPage view={await view(c)} section={section} />)
  })
  app.post('/s/:slug/new', async (c) => {
    const user = c.get('user')
    if (!user) return message(c, 403, 'Not signed in', 'Sign in and try again.')
    const section = await forum.findSection(sql, c.req.param('slug'))
    if (!section) return notFound(c)
    const f = await form(c)
    const title = f.get('title').replace(/\s+/g, ' ')
    const body = f.get('body')
    const problem = !title || title.length > 150 ? 'Give the topic a title of at most 150 characters.'
      : !body || body.length > MAX_BODY ? 'Write a message of at most 20,000 characters.'
      : !postLimit.take(user.id) ? 'You are posting very quickly. Wait a minute and try again.'
      : undefined
    if (problem) {
      return page(c, <NewTopicPage view={await view(c)} section={section} title={title} body={body} problem={problem} />, 400)
    }
    return c.redirect(forum.topicPath(await forum.createTopic(sql, section.id, user.id, title, body)), 303)
  })

  app.get(`/t/:id${ID}/:slug?`, async (c) => {
    const topic = await forum.findTopic(sql, c.req.param('id'))
    const n = pageNumber(c)
    if (!topic || n > forum.pageCount(topic.reply_count + 1)) return notFound(c)
    const path = forum.topicPath(topic)
    if (c.req.path !== path) return c.redirect(n > 1 ? `${path}?page=${n}` : path, 301)
    const posts = await forum.listPosts(sql, topic.id, n)
    return page(c, <TopicPage view={await view(c)} topic={topic} posts={posts} page={n} />)
  })
  app.post(`/t/:id${ID}/reply`, async (c) => {
    const user = c.get('user')
    if (!user) return message(c, 403, 'Not signed in', 'Sign in and try again.')
    const topic = await forum.findTopic(sql, c.req.param('id'))
    if (!topic) return notFound(c)
    const body = (await form(c)).get('body')
    const problem = !body || body.length > MAX_BODY ? 'Write a reply of at most 20,000 characters.'
      : !postLimit.take(user.id) ? 'You are posting very quickly. Wait a minute and try again.'
      : undefined
    if (problem) {
      const n = forum.pageCount(topic.reply_count + 1)
      const posts = await forum.listPosts(sql, topic.id, n)
      return page(c, <TopicPage view={await view(c)} topic={topic} posts={posts} page={n} body={body} problem={problem} />, 400)
    }
    const reply = await forum.createReply(sql, topic.id, user.id, body)
    if (!reply) return notFound(c)
    return c.redirect(`${forum.topicPath(reply.topic)}?page=${reply.page}#post-${reply.postId}`, 303)
  })

  // Admin

  app.use('/admin/*', async (c, next) => {
    // Hidden rather than refused, for members as well as visitors.
    if (c.get('user')?.role !== 'admin') return notFound(c)
    await next()
  })
  const adminPage = async (c: Context<Env>, problem?: string, values?: Record<string, string>) =>
    page(c, <AdminPage view={await view(c)} sections={await forum.listSections(sql)} problem={problem} values={values} />,
      problem ? 400 : 200)

  app.get('/admin', (c) => adminPage(c))
  app.post('/admin/settings', async (c) => {
    const f = await form(c)
    const values = { name: f.get('name'), accent: f.get('accent').toLowerCase(), headerLinks: f.get('headerLinks'), footerLinks: f.get('footerLinks') }
    const header = parseLinks(values.headerLinks)
    const footer = parseLinks(values.footerLinks)
    if (!values.name || values.name.length > 60) return adminPage(c, 'Give the forum a name of at most 60 characters.', values)
    if (!isColour(values.accent)) return adminPage(c, 'The accent colour must look like #a3324a.', values)
    if ('error' in header) return adminPage(c, `This header link doesn’t look right: ${header.error}`, values)
    if ('error' in footer) return adminPage(c, `This footer link doesn’t look right: ${footer.error}`, values)
    await saveSettings(sql, { name: values.name, accent: values.accent, headerLinks: header.links, footerLinks: footer.links })
    return c.redirect('/admin', 303)
  })
  app.post('/admin/sections', async (c) => {
    const f = await form(c)
    const values = { sectionName: f.get('sectionName'), description: f.get('description') }
    if (values.sectionName.length > 60 || values.description.length > 200 || !forum.slugify(values.sectionName)) {
      return adminPage(c, 'Give the section a name with at least one letter a–z or a number, at most 60 characters.', values)
    }
    if (!(await forum.addSection(sql, values.sectionName, values.description))) {
      return adminPage(c, 'There is already a section with that name.', values)
    }
    return c.redirect('/admin', 303)
  })

  app.notFound((c) => notFound(c) as Promise<Response>)
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    console.error(err)
    // Plain text: the page layout needs the database, which may be the problem.
    return c.text('Something went wrong. Try again in a moment.', 500)
  })

  return app
}
