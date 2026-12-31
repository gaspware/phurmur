import { readFile as readFileAsync } from 'node:fs/promises'
import { extname } from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'
import { adminRoutes } from '../admin/routes.tsx'
import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import { textOn } from '../core/settings.ts'
import { extensionRoutes } from '../extensions/routes.tsx'
import { forumRoutes } from '../forum/routes.tsx'
import { findSession, hasUsers } from '../members/queries.ts'
import { memberRoutes } from '../members/routes.tsx'
import { setupRoutes } from '../members/setup.tsx'
import { createWeb, type C, type Env } from './context.tsx'
import { readFile } from './version.ts'

const assetTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
}

export function createApp(forum: Forum, setupCode: string) {
  const app = new Hono<Env>()
  const web = createWeb(forum)
  const css = readFile('public/style.css')

  app.get('/healthz', async (c) => {
    await forum.sql`SELECT 1`
    return c.text('ok')
  })

  app.use(secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"], styleSrc: ["'self'"], scriptSrc: ["'self'"], connectSrc: ["'self'"], imgSrc: ["'self'"],
      fontSrc: ["'self'"], formAction: ["'self'"], baseUri: ["'none'"], frameAncestors: ["'none'"],
    },
    // The default also covers subdomains, which may belong to other services.
    strictTransportSecurity: 'max-age=15552000',
    referrerPolicy: 'same-origin',
  }))

  app.get('/style.css', (c) => c.body(css, 200, { 'Content-Type': assetTypes['.css']!, 'Cache-Control': 'public, max-age=86400' }))
  app.get('/brand.css', (c) => {
    const { accent } = forum.settings.all
    return c.body(`:root{--accent:${accent};--on-accent:${textOn(accent)}}\n`, 200, {
      'Content-Type': assetTypes['.css']!, 'Cache-Control': 'public, max-age=300',
    })
  })
  app.get('/x-assets/*', async (c) => {
    const file = forum.ext.assetFile(c.req.path)
    const type = file && assetTypes[extname(file)]
    const data = type ? await readFileAsync(file).catch(() => null) : null
    if (!type || !data) return c.text('Not found', 404)
    return c.body(data, 200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' })
  })

  app.use(csrf({ origin: forum.config.origin }))
  const limit = (maxSize: number) => bodyLimit({
    maxSize,
    onError: (c) => {
      c.set('who', c.get('who') ?? { user: null, isAdmin: false, can: () => false })
      return web.message(c as C, 413, t('Too large'), t('That is more than Phurmur accepts at once.')) as Promise<Response>
    },
  })
  const small = limit(256 * 1024)
  const large = limit(20 * 1024 * 1024)
  // Only the page that takes extension files may be sent more.
  app.use((c, next) => (c.req.path === '/admin/extensions/install' ? large : small)(c, next))

  // Set once and never unset, so the check stops costing a query.
  let ready = false
  app.use(async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    const token = web.cookie.get(c, 'session')
    const user = token ? await findSession(forum.sql, token) : null
    const { permissions } = forum
    const groups = permissions.groupsOf(user?.groups ?? null)
    c.set('who', {
      user,
      isAdmin: groups.some((g) => g.system === 'admins'),
      can: (permission, section) => permissions.can(groups, permission, section),
    })
    ready ||= await hasUsers(forum.sql)
    if (!ready && c.req.path !== '/setup') return c.redirect('/setup')
    await next()
  })

  setupRoutes(app, web, setupCode)
  memberRoutes(app, web)
  forumRoutes(app, web)
  extensionRoutes(app, web)
  adminRoutes(app, web)

  app.notFound((c) => web.notFound(c) as Promise<Response>)
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    console.error(err)
    // Plain text: the page layout may be what failed.
    return c.text(t('Something went wrong. Try again in a moment.'), 500)
  })
  return app
}
