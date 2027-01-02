import type { Child } from 'hono/jsx'
import type { Forum } from '../core/forum.ts'
import { language, t } from '../core/i18n.ts'
import type { App, C, Web } from '../web/context.tsx'
import { findPage } from './pages.ts'

/** Where the forum's own front page is. It moves when the admin chooses another one for /. */
export const forumPath = (forum: Forum) => (forum.settings.all.frontPage ? '/forum' : '/')

/** The front page, which is the forum's own, one of the admin's pages, or one that an extension makes. */
export function frontRoutes(app: App, web: Web) {
  const { forum } = web

  const metaFor = (c: C, path: string) => {
    const { name, description } = forum.settings.all
    const page = web.pageNumber(c)
    return {
      path: page > 1 && path === '/' ? `/?page=${page}` : path, description,
      data: path === '/' && page === 1 ? [{ '@type': 'WebSite', name, url: `${forum.config.origin}/`, ...(description ? { description } : {}), inLanguage: language() }] : undefined,
    }
  }
  const own = (c: C, path: string) => web.page(c, path === '/' ? null : t('Forum'), null, 200, { page: 'home', feed: '/feed.xml', meta: { ...metaFor(c, path), path } })

  const chosen = async (c: C, id: string) => {
    const meta = { feed: '/feed.xml', meta: metaFor(c, '/') }
    const pageId = /^page:([1-9]\d{0,17})$/.exec(id)?.[1]
    if (pageId) {
      const page = await findPage(forum.sql, { id: pageId })
      if (!page || !(page.published || c.var.who.isAdmin)) return null
      const layout = c.get('draft')?.layouts[`page-${page.id}`] ?? page.layout
      return web.page(c, null, <h1 class={page.showTitle ? undefined : 'unseen'}>{page.title}</h1>, 200, { page: 'own', layout, ...meta })
    }
    const front = forum.ext.frontPages.get(id)
    if (!front) return null
    try {
      const query = Object.fromEntries(Object.entries(c.req.query()).filter((e): e is [string, string] => e[1] !== undefined))
      const { member, admin, can } = web.slotContext(c)(front.extension)
      const result = await front.render({ member, admin, can, query })
      if (!result) return null
      if ('redirect' in result) return c.redirect(result.redirect, 303)
      const title = result.title || null
      return await web.page(c, title, <><h1 class={title ? undefined : 'unseen'}>{title ?? forum.settings.all.name}</h1>{result.body as Child}</>, 200, { page: null, of: front.layout, ...meta })
    } catch (err) {
      // The front page must never be the page that fails.
      forum.report(`extension ${front.extension}`, err)
      return null
    }
  }

  app.get('/', async (c) => {
    // An admin can look at one before choosing it.
    const look = c.var.who.isAdmin || c.get('draft') ? c.req.query('front') : undefined
    const id = look ?? forum.settings.all.frontPage
    return (id && (await chosen(c, id))) || own(c, '/')
  })
  app.get('/forum', (c) => (forumPath(forum) === '/' ? c.redirect('/', 303) : own(c, '/forum')))
}
