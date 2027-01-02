import { createShell } from '../admin/shell.tsx'
import { t } from '../core/i18n.ts'
import type { App, Web } from '../web/context.tsx'

/** Pages added by extensions, under /x/<extension id>/. */
export function extensionRoutes(app: App, web: Web) {
  const { forum } = web
  const { show } = createShell(web)
  app.on(['GET', 'POST'], '/x/:id/*', async (c) => {
    const id = c.req.param('id')
    const path = c.req.path.split('/').slice(3).map(decode).join('/')
    const route = forum.ext.findRoute(c.req.method, id, path)
    if (!route) return web.notFound(c)
    const { member, admin, can } = web.slotContext(c)(id)
    const query = Object.fromEntries(Object.entries(c.req.query()).filter((e): e is [string, string] => e[1] !== undefined))
    const form = c.req.method === 'POST' ? (await web.form(c)).all() : {}
    let result
    try {
      result = await route.handle({ params: route.params, query, form, member, admin, can })
    } catch (err) {
      forum.report(`extension ${id}`, err)
      return web.message(c, 500, 'Something went wrong', 'The problem has been logged for the admin.')
    }
    if (!result) return web.notFound(c)
    if ('redirect' in result) return c.redirect(result.redirect, 303)
    if ('json' in result) return c.json(result.json as object, (result.status ?? 200) as 200)
    if (result.menu === 'admin') return c.var.who.isAdmin ? show(c, result.title, result.body, undefined, (result.status ?? 200) as 200) : web.notFound(c)
    return web.page(c, result.title, <>{result.menu === 'moderation' && <nav class="crumbs" aria-label={t('Where you are')}><a href="/moderation">{t('Moderation')}</a></nav>}<h1>{result.title}</h1>{result.body}</>, (result.status ?? 200) as 200, {
      page: null, of: result.layout && `${id}:${result.layout}`,
      meta: result.menu || !result.meta ? undefined : { description: result.meta.description, image: localOnly(result.meta.image), path: localOnly(result.meta.path) ?? c.req.path },
    })
  })
}

/** An address on this forum, because the origin is put before it. */
const localOnly = (path: string | null | undefined) => (path && /^\/(?!\/)/.test(path) ? path : undefined)

function decode(part: string): string {
  try {
    // A slash inside one part must not turn into two parts.
    return decodeURIComponent(part).replaceAll('/', '')
  } catch {
    return part
  }
}
