import { readFileSync } from 'node:fs'
import { readFile as readFileAsync } from 'node:fs/promises'
import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'
import { statisticsRoutes } from '../admin/statistics.tsx'
import { apiRoutes } from '../rest/routes.ts'
import { keyRoutes } from '../rest/keys.tsx'
import { designRoutes } from '../admin/design.tsx'
import { guideRoutes } from '../admin/guide.tsx'
import { searchAdminRoutes } from '../admin/search.tsx'
import { systemRoutes } from '../admin/system.tsx'
import { marketplaceRoutes } from '../admin/marketplace.tsx'
import { adminRoutes } from '../admin/routes.tsx'
import { writingAdminRoutes } from '../admin/writing.tsx'
import type { Forum } from '../core/forum.ts'
import { inLanguage, t, wantedLanguage } from '../core/i18n.ts'
import { extensionRoutes } from '../extensions/routes.tsx'
import { findingRoutes } from '../forum/finding.tsx'
import { identityRoutes } from '../members/identity.tsx'
import { watchingRoutes } from '../forum/watching.tsx'
import { forumRoutes } from '../forum/routes.tsx'
import { frameHosts } from '../forum/previews.ts'
import { findSession, hasUsers, type SessionUser } from '../members/queries.ts'
import { noticeRoutes, unsubscribeRoute } from '../members/notice-routes.tsx'
import { messageRoutes } from '../messages/routes.tsx'
import { passwordsOn } from '../members/outside.ts'
import { memberRoutes } from '../members/routes.tsx'
import { setupRoutes } from '../members/setup.tsx'
import { moderationRoutes } from '../moderation/routes.tsx'
import { isStaff, whoOf } from '../core/permissions.ts'
import { createWeb, type C, type Env } from './context.tsx'
import { liveRoute } from './live.ts'
import { readFile } from './version.ts'

const assetTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
}

/** Files in public/. The visual editor is put together by npm run build:editor, and writing works without it. */
const asset = (name: string) => {
  try {
    return readFile(`public/${name}`)
  } catch (err) {
    if (name !== 'editor.js') throw err
    console.warn('The visual editor is missing. Make it with: npm run build:editor')
    return ''
  }
}

export function createApp(forum: Forum, setupCode: string) {
  const app = new Hono<Env>()
  const web = createWeb(forum)

  app.get('/healthz', async (c) => {
    await forum.sql`SELECT 1`
    return c.text('ok')
  })

  // Around the next one, which sets the headers of every answer.
  app.use(async (c, next) => {
    await next()
    if (!forum.settings.all.searchable) c.header('X-Robots-Tag', 'noindex')
    // An SVG opened by itself is a page, so it gets no rights at all.
    if (c.res.headers.get('content-type')?.startsWith('image/')) c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
  })
  app.use(secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"], manifestSrc: ["'self'"], styleSrc: ["'self'"], scriptSrc: ["'self'"], connectSrc: ["'self'"], imgSrc: ["'self'"],
      fontSrc: ["'self'"], formAction: ["'self'"], baseUri: ["'none'"],
      // The layout editor shows the forum in a frame, and videos in posts play in one.
      frameSrc: ["'self'", ...frameHosts], frameAncestors: ["'self'"],
    },
    // The default also covers subdomains, which may belong to other services.
    strictTransportSecurity: 'max-age=15552000',
    referrerPolicy: 'same-origin',
  }))

  const forever = 'public, max-age=31536000, immutable'
  const send = (c: Context, path: string, data: Uint8Array | null, cache: string) => {
    const type = assetTypes[extname(path)]
    if (!type || !data) return c.text('Not found', 404)
    return c.body(data as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': type, 'Cache-Control': cache })
  }
  const file = (path: string | null) => (path ? readFileAsync(path).catch(() => null) : null)
  for (const name of ['style.css', 'admin.css', 'layout-editor.js', 'drag.js', 'sections.js', 'links.js', 'look-editor.js', 'preview.js', 'page.js', 'write.js', 'passkey.js', 'live.js', 'push.js', 'editor.js']) {
    const data = new TextEncoder().encode(asset(name))
    const small = gzipSync(data)
    app.get(`/${name}`, (c) => {
      const packed = /\bgzip\b/.test(c.req.header('accept-encoding') ?? '')
      c.header('Vary', 'Accept-Encoding')
      if (packed) c.header('Content-Encoding', 'gzip')
      return send(c, name, packed ? small : data, 'public, max-age=86400')
    })
  }
  app.get('/theme.css', (c) => send(c, 'theme.css', new TextEncoder().encode(forum.themes.sheet()), 'public, max-age=300'))
  app.get('/theme-files/*', async (c) => send(c, c.req.path, await file(forum.themes.file(c.req.path)), forever))
  app.get('/images/:file', async (c) => send(c, c.req.path, await forum.images.read(c.req.param('file')), forever))
  app.get('/uploads/:file', async (c) => {
    const name = c.req.param('file')
    const data = await forum.uploads.read(name)
    if (!data || !name.endsWith('.file')) return send(c, c.req.path, data, forever)
    // Never shown in the browser, so a file can't act as a page of the forum.
    const called = encodeURIComponent((await forum.uploads.nameOf(name)) ?? 'file').replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)
    return c.body(data as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${called}`, 'Cache-Control': forever,
    })
  })
  app.get('/x-assets/*', async (c) => send(c, c.req.path, await file(forum.ext.assetFile(c.req.path)), 'public, max-age=86400'))

  // What a phone needs to put the forum on its home screen, and a browser to show notifications.
  app.get('/manifest.webmanifest', (c) => {
    const { name } = forum.settings.all
    c.header('Cache-Control', 'public, max-age=3600')
    return c.body(JSON.stringify({ name, short_name: name.slice(0, 30), start_url: '/', scope: '/', display: 'standalone', icons: [{ src: '/icon', sizes: 'any' }, { src: '/icon', sizes: '512x512' }] }),
      200, { 'Content-Type': 'application/manifest+json' })
  })
  const ownIcon = readFileSync(fileURLToPath(new URL('../../public/icon.png', import.meta.url)))
  app.get('/icon', async (c) => {
    const { icon } = forum.settings.all
    const data = icon && (await forum.images.read(icon))
    return send(c, data ? icon : 'icon.png', data || ownIcon, 'public, max-age=3600')
  })
  const worker = asset('sw.js')
  app.get('/sw.js', (c) => c.body(worker, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))

  unsubscribeRoute(app, web)
  // Also before the sessions: a program shows a key, and a cookie means nothing there.
  apiRoutes(app, web)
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
  // Only the pages that take files may be sent more.
  const takesFiles = ['/admin/extensions/install', '/admin/themes/install', '/admin/images']
  // A bit more than a file may be, so the page can say that it is too large.
  const upload: MiddlewareHandler = (c, next) => limit((Math.max(20, forum.settings.all.fileMb) + 5) * 1024 * 1024)(c, next)
  const takesUpload = /^\/(uploads|account\/avatar|s\/[^/]+\/new|t\/\d+\/reply|posts\/\d+\/edit|messages\/new|messages\/\d+)$/
  // Written to disk as they arrive, after a check of who sends them.
  const takesBackup = ['/admin/system/upload', '/setup/restore']
  app.use((c, next) => (takesBackup.includes(c.req.path) ? next() : (takesFiles.includes(c.req.path) ? large : takesUpload.test(c.req.path) ? upload : small)(c, next)))

  /** What people can still send while they are suspended. */
  const mayAlways = /^\/(sign-in|sign-out|forgot|reset|confirm|account|auth|passkeys)(\/|$)/
  // Set once and never unset, so the check stops costing a query.
  let ready = false
  app.use(async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    const token = web.cookie.get(c, 'session')
    const user = token ? await findSession(forum.sql, token) : null
    const { permissions } = forum
    c.set('who', whoOf(permissions, user))
    ready ||= await hasUsers(forum.sql)
    // The setup speaks the language of whoever does it. Visitors get the forum's.
    return inLanguage(ready ? user?.language : wantedLanguage(c.req.header('accept-language')), () => enter(c, next, user))
  })
  const enter = async (c: C, next: () => Promise<void>, user: SessionUser | null): Promise<Response | void> => {
    const { permissions } = forum
    const groups = permissions.groupsOf(user?.groups ?? null)
    // Here, so it also covers the forms of extensions.
    if (user?.suspended && c.req.method === 'POST' && !mayAlways.test(c.req.path)) {
      return web.message(c, 403, t('You are suspended'), t('You can read but not write for now.'))
    }
    // A stolen password of someone who runs the forum does the most harm.
    if (user?.hasPassword && !user.twoStep && forum.settings.all.staffTwoStep && passwordsOn(forum) && isStaff(permissions, groups) && !mayAlways.test(c.req.path)) {
      return c.redirect('/account/two-step?required', 303)
    }
    // The layout editor shows pages with unsaved changes, also as a visitor sees them.
    const preview = c.req.query('preview')
    if (preview && user && c.var.who.isAdmin) {
      c.set('draft', forum.themes.drafts.get(user.id) ?? { layouts: {} })
      if (preview === 'guest') {
        const guests = permissions.groupsOf(null)
        c.set('asGuest', true)
        c.set('who', { user: null, isAdmin: false, can: (permission, section) => permissions.can(guests, permission, section) })
      }
    }
    if (!ready && !['/setup', '/setup/restore', '/setup/restore-file'].includes(c.req.path)) return c.redirect('/setup')
    await next()
  }

  setupRoutes(app, web, setupCode)
  memberRoutes(app, web)
  keyRoutes(app, web)
  messageRoutes(app, web)
  moderationRoutes(app, web)
  noticeRoutes(app, web)
  liveRoute(app, web)
  findingRoutes(app, web)
  watchingRoutes(app, web)
  identityRoutes(app, web)
  forumRoutes(app, web)
  extensionRoutes(app, web)
  adminRoutes(app, web)
  writingAdminRoutes(app, web)
  designRoutes(app, web)
  searchAdminRoutes(app, web)
  statisticsRoutes(app, web)
  marketplaceRoutes(app, web)
  systemRoutes(app, web)
  guideRoutes(app, web)

  app.notFound((c) => web.notFound(c) as Promise<Response>)
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    console.error(err)
    // Plain text: the page layout may be what failed.
    return c.text(t('Something went wrong. Try again in a moment.'), 500)
  })
  return app
}
