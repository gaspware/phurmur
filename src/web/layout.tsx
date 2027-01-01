import type { Child } from 'hono/jsx'
import type { PageKind } from '../blocks/layout.ts'
import { renderArea, type View } from '../blocks/render.tsx'
import { t } from '../core/i18n.ts'
import { countNotices } from '../members/notices.ts'
import { countOpen, FOREVER } from '../moderation/queries.ts'
import { Time } from './parts.tsx'
import type { C, Web } from './context.tsx'
import { version } from './version.ts'

/** The whole page: head, header, content between its blocks, and footer. */
export async function pageParts(web: Web, c: C, title: string | null, content: Child, view: View) {
  const { forum } = web
  const { user, isAdmin } = c.var.who
  const draft = c.get('draft')
  const settings = forum.settings.all
  // The admin pages leave the theme out, so a mistake in it can always be undone.
  const admin = isAdmin && c.req.path.startsWith('/admin')
  const layoutOf = (page: PageKind) => draft?.layouts[page] ?? forum.themes.layout(page)
  const own = view.layout ?? (view.page && view.page !== 'own' ? layoutOf(view.page) : {})
  const site = layoutOf('site')
  const show = (layout: typeof site, area: string) => renderArea(web, c, view, layout, area)
  const [header, announcement, footer, above, main, side, below] = await Promise.all([
    ...['header', 'announcement', 'footer'].map((area) => (admin ? [] : show(site, area))),
    ...['above', 'main', 'side', 'below'].map((area) => show(own, area)),
  ])
  const moderated = web.moderated(c)
  const open = moderated.length ? await countOpen(forum.sql, moderated) : null
  const notices = user ? await countNotices(forum.sql, user.id, web.viewable(c)) : 0
  const path = c.req.method === 'GET' ? c.req.path : '/'
  const mode = admin ? 'auto' : (draft?.look ?? forum.themes.look).mode

  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content={mode === 'auto' ? 'light dark' : mode} />
        <title>{title ? `${title} · ${settings.name}` : settings.name}</title>
        <link rel="stylesheet" href={`/style.css?v=${version}`} />
        {admin && <link rel="stylesheet" href={`/admin.css?v=${version}`} />}
        {forum.ext.styles.map((href) => <link rel="stylesheet" href={href} />)}
        {!admin && forum.themes.stylesheets.map((href) => <link rel="stylesheet" href={href} />)}
        {!admin && <link rel="stylesheet" href={draft ? '/admin/preview.css' : forum.themes.sheetUrl} data-theme />}
        {view.feed && <link rel="alternate" type="application/atom+xml" title={title ?? settings.name} href={view.feed} />}
        {forum.ext.scripts.map((src) => <script type="module" src={src}></script>)}
      </head>
      <body class={`page-${view.page ?? 'other'}`}>
        <a class="skip" href="#main">{t('Skip to content')}</a>
        {announcement!.length > 0 && <div class="announcements">{announcement}</div>}
        <header class="bar">
          <div class="wrap">
            {admin ? <a class="brand" href="/">{settings.name}</a> : header}
            <div class="account">
              <a href="/search">{t('Search')}</a>
              {user ? (
                <>
                  <a href={`/u/${encodeURIComponent(user.username)}`}>{user.username}</a>
                  <a href="/unread">{t('Unread')}</a>
                  <a href="/notifications">{notices ? t('Notifications ({n})', { n: notices }) : t('Notifications')}</a>
                  <a href="/account">{t('Account')}</a>
                  {open && <a href="/moderation">{open.waiting + open.reports ? t('Moderation ({n})', { n: open.waiting + open.reports }) : t('Moderation')}</a>}
                  {isAdmin && <a href="/admin">{t('Admin')}</a>}
                  <form method="post" action="/sign-out"><button class="plain">{t('Sign out')}</button></form>
                </>
              ) : (
                <a href={`/sign-in?next=${encodeURIComponent(path)}`}>{t('Sign in')}</a>
              )}
            </div>
          </div>
        </header>
        <main id="main" class="wrap">
          {user?.suspended && (
            <p class="problem">
              {user.suspended.until >= FOREVER ? t('You are suspended, so you can read but not write.') : <>{t('You are suspended, so you can read but not write until')} <Time at={user.suspended.until} />.</>}
              {' '}{t('Reason: {reason}', { reason: user.suspended.reason })}
            </p>
          )}
          {user && !user.suspended && user.warnings > 0 && path !== '/account' && <p class="problem"><a href="/account">{t('You have a warning from the moderators.')}</a></p>}
          {view.page === 'home' && <h1 class="unseen">{settings.name}</h1>}
          {above!.length > 0 && <div class="area">{above}</div>}
          {side!.length > 0 ? (
            <div class="with-side">
              <div>{content}{main!.length > 0 && <div class="area">{main}</div>}</div>
              <aside class="area">{side}</aside>
            </div>
          ) : <>{content}{main!.length > 0 && <div class="area">{main}</div>}</>}
          {below!.length > 0 && <div class="area">{below}</div>}
        </main>
        <footer class="wrap">
          {footer}
          <span>{t('Runs on Phurmur')}</span>
        </footer>
      </body>
    </html>
  )
}
