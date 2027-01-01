import { t } from '../core/i18n.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Time } from '../web/parts.tsx'
import * as n from './notices.ts'

export function noticeRoutes(app: App, web: Web) {
  const { sql } = web.forum

  app.get('/notifications', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const list = await n.listNotices(sql, user.id, web.viewable(c))
    return web.page(c, t('Notifications'), (
      <>
        <div class="heading">
          <h1>{t('Notifications')}</h1>
          {list.some((x) => !x.seen) && <form method="post"><button class="button quiet">{t('Mark all as read')}</button></form>}
        </div>
        {list.length ? (
          <ul class="list">
            {list.map((x) => (
              <li class={x.seen ? undefined : 'unread'}>
                <div><a href={`/notifications/${x.id}`}>{n.noticeText(x)}</a> {!x.seen && <span class="tag new">{t('New')}</span>}</div>
                <p class="meta"><Time at={x.createdAt} /></p>
              </li>
            ))}
          </ul>
        ) : <p>{t('Nothing yet. You hear here about what you follow, and when someone mentions or quotes you.')}</p>}
        <p class="meta"><a href="/following">{t('What you follow')}</a> · <a href="/account">{t('Choose what you also get on your phone or by email')}</a></p>
      </>
    ))
  })
  app.post('/notifications', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    await n.markNotices(sql, user.id)
    return c.redirect('/notifications', 303)
  })
  app.get(`/notifications/:id${ID}`, async (c) => {
    const { user } = c.var.who
    const notice = user && (await n.findNotice(sql, user.id, c.req.param('id'), web.viewable(c)))
    if (!user || !notice) return web.notFound(c)
    await n.markNotices(sql, user.id, notice.id)
    return c.redirect(n.noticePath(notice))
  })

  app.get('/unsubscribe/:token', async (c) => {
    const stop = n.readUnsubscribe(web.forum.vault, c.req.param('token'))
    if (!stop) return web.notFound(c)
    const all = n.unsubscribeToken(web.forum.vault, { user: stop.user, topic: null })
    return web.page(c, t('Stop messages'), (
      <>
        <h1>{t('Stop messages')}</h1>
        {stop.summary && <form method="post"><p><button class="button">{t('Stop the summaries')}</button></p></form>}
        {stop.watch && <form method="post"><p><button class="button">{t('Stop these messages')}</button></p></form>}
        {stop.topic && <form method="post"><p><button class="button">{t('Stop following this topic')}</button></p></form>}
        <form method="post" action={`/unsubscribe/${all}`}><p><button class="button quiet">{t('Stop all emails about what is new')}</button></p></form>
      </>
    ))
  })
}

/**
 * The button in mail programs sends this without an Origin header, so it is registered
 * before the check for forms from other sites. The sealed token is what allows it.
 */
export function unsubscribeRoute(app: App, web: Web) {
  app.post('/unsubscribe/:token', async (c: C) => {
    c.set('who', { user: null, isAdmin: false, can: () => false })
    const stop = n.readUnsubscribe(web.forum.vault, c.req.param('token')!)
    if (!stop) return web.notFound(c)
    await n.unsubscribe(web.forum.sql, stop)
    return web.message(c, 200, t('Done'), stop.watch ? t('You no longer follow that.') : stop.summary ? t('You get no more summaries.') : stop.topic ? t('You no longer follow that topic.') : t('You get no more notifications by email.'))
  })
}
