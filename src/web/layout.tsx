import type { Child } from 'hono/jsx'
import { renderArea, type View } from '../blocks/render.tsx'
import { language, t } from '../core/i18n.ts'
import { countNotices } from '../members/notices.ts'
import { countNew, countReported } from '../messages/queries.ts'
import { countOpen, FOREVER } from '../moderation/queries.ts'
import { Icon } from './icons.tsx'
import { Avatar, Time } from './parts.tsx'
import type { C, Web } from './context.tsx'
import { version } from './version.ts'
import { raw } from 'hono/html'

/** The whole page: head, header, content between its blocks, and footer. */
export async function pageParts(web: Web, c: C, title: string | null, content: Child, view: View) {
  const { forum } = web
  const { user, isAdmin } = c.var.who
  const draft = c.get('draft')
  const settings = forum.settings.all
  // The admin pages leave the theme out, so a mistake in it can always be undone.
  const admin = isAdmin && (c.req.path.startsWith('/admin') || view.admin)
  const layoutOf = (page: string) => draft?.layouts[page] ?? forum.themes.layout(page)
  const own = view.layout ?? (view.of ? layoutOf(view.of) : view.page && view.page !== 'own' ? layoutOf(view.page) : {})
  const site = layoutOf('site')
  const show = (layout: typeof site, area: string) => renderArea(web, c, view, layout, area)
  const [top, header, announcement, footer, bottom, above, left, main, side, below] = await Promise.all([
    ...['top', 'header', 'announcement', 'footer', 'bottom'].map((area) => (admin ? [] : show(site, area))),
    ...['above', 'left', 'main', 'side', 'below'].map((area) => show(own, area)),
  ])
  const moderated = web.moderated(c)
  const warns = !!user && c.var.who.can('members.warn')
  const open = moderated.length || warns ? await countOpen(forum.sql, moderated) : null
  if (open && warns) open.reports += await countReported(forum.sql)
  const messages = user ? await countNew(forum.sql, user.id) : 0
  const notices = user ? await countNotices(forum.sql, user.id, web.viewable(c)) : 0
  const writes = user && web.viewable(c).some((id) => c.var.who.can('topic.create', id))
  const here = view.page === 'section' && view.section && c.var.who.can('topic.create', view.section.id) ? `/s/${view.section.slug}/new` : '/new'
  const waiting = open ? open.waiting + open.reports : 0
  const path = c.req.method === 'GET' ? c.req.path : '/'
  const mode = admin ? 'auto' : (draft?.look ?? forum.themes.look).mode

  return (
    <html lang={language()}>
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
        <link rel="icon" href="/icon" />
        <link rel="apple-touch-icon" href="/icon" />
        <link rel="manifest" href="/manifest.webmanifest" />
        {view.meta && <Meta meta={view.meta} title={title ?? settings.name} site={settings.name} origin={forum.config.origin} spare={settings.shareImage && `/images/${settings.shareImage}`} />}
        {path === '/' && settings.verifyGoogle && <meta name="google-site-verification" content={settings.verifyGoogle} />}
        {path === '/' && settings.verifyBing && <meta name="msvalidate.01" content={settings.verifyBing} />}
        {view.feed && <link rel="alternate" type="application/atom+xml" title={title ?? settings.name} href={view.feed} />}
        <script type="module" src={`/page.js?v=${version}`}></script>
        {!admin && !draft && (user || view.topic) && <script type="module" src={`/live.js?v=${version}`}></script>}
        {forum.ext.scripts.map((src) => <script type="module" src={src}></script>)}
      </head>
      <body class={`page-${view.page ?? 'other'}`}>
        <a class="skip" href="#main">{t('Skip to content')}</a>
        {top!.length > 0 && <div class="site-top">{top}</div>}
        {announcement!.length > 0 && <div class="announcements">{announcement}</div>}
        <header class="bar">
          <div class="wrap">
            {admin ? <a class="brand" href="/">{settings.name}</a> : header}
            <form action="/search" role="search" class="find">
              <Icon name="search" /><input type="search" name="q" maxlength={200} aria-label={t('Search the forum')} placeholder={t('Search')} />
            </form>
            <div class="account">
              <a href="/search" class="tap find-link"><Icon name="search" /><span class="unseen">{t('Search')}</span></a>
              {user ? (
                <>
                  {writes && <a class="button start" href={here}><Icon name="plus" /><span>{t('New topic')}</span></a>}
                  {(messages > 0 || c.var.who.can('message.send')) && (
                    <a href="/messages" class="tap" title={t('Messages')} data-count="messages" data-label={t('Messages')}>
                      <Icon name="mail" /><span class="unseen">{messages ? t('Messages ({n})', { n: messages }) : t('Messages')}</span>
                      {messages > 0 && <span class="badge" aria-hidden="true">{messages > 99 ? '99+' : messages}</span>}
                    </a>
                  )}
                  <a href="/notifications" class="tap" title={t('Notifications')} data-count="notifications" data-label={t('Notifications')}>
                    <Icon name="bell" /><span class="unseen">{notices ? t('Notifications ({n})', { n: notices }) : t('Notifications')}</span>
                    {notices > 0 && <span class="badge" aria-hidden="true">{notices > 99 ? '99+' : notices}</span>}
                  </a>
                  <details class="menu">
                    <summary>
                      <Avatar name={user.username} src={user.avatar} /><span class="unseen">{t('Your menu')}</span>
                      {waiting > 0 && <span class="badge" aria-hidden="true">{waiting}</span>}
                    </summary>
                    <div>
                      <a href={`/u/${encodeURIComponent(user.username)}`}>{user.username}</a>
                      <a href="/messages">{t('Messages')}</a>
                      <a href="/unread">{t('Unread')}</a>
                      <a href="/saved">{t('Saved posts')}</a>
                      <a href="/drafts">{t('Drafts')}</a>
                      {forum.ext.links('menu', c.var.who.can).map((l) => <a href={l.href}>{l.label}</a>)}
                      <a href="/account">{t('Account')}</a>
                      {open && <a href="/moderation" class="apart">{waiting ? t('Moderation ({n})', { n: waiting }) : t('Moderation')}</a>}
                      {isAdmin && <a href="/admin" class={open ? undefined : 'apart'}>{t('Admin')}</a>}
                      <form method="post" action="/sign-out" class="apart"><button>{t('Sign out')}</button></form>
                    </div>
                  </details>
                </>
              ) : (
                <>
                  <a href={`/sign-in?next=${encodeURIComponent(path)}`}>{t('Sign in')}</a>
                  {settings.signUp && !settings.oidcOnly && <a class="button" href="/sign-up">{t('Join')}</a>}
                </>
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
          {side!.length > 0 || left!.length > 0 ? (
            <div class={`with-side${left!.length ? ' with-left' : ''}${side!.length ? '' : ' only-left'}`}>
              <div>{content}{main!.length > 0 && <div class="area">{main}</div>}</div>
              {left!.length > 0 && <aside class="area at-left">{left}</aside>}
              {side!.length > 0 && <aside class="area">{side}</aside>}
            </div>
          ) : <>{content}{main!.length > 0 && <div class="area">{main}</div>}</>}
          {below!.length > 0 && <div class="area">{below}</div>}
        </main>
        <footer class="wrap">
          {footer}
          <span>{t('Runs on Phurmur')}</span>
        </footer>
        {bottom!.length > 0 && <div class="site-bottom">{bottom}</div>}
      </body>
    </html>
  )
}

function Meta({ meta: { path, description, image: own, article, data, unlisted, text }, title, site, origin, spare }: { meta: NonNullable<View['meta']>; title: string; site: string; origin: string; /** The picture for pages that have none. */ spare: string }) {
  const url = origin + path
  const image = own || spare
  return (
    <>
      <link rel="canonical" href={url} />
      {unlisted && <meta name="robots" content="noindex" />}
      {text && <link rel="alternate" type="text/markdown" href={text} />}
      {description && <meta name="description" content={description} />}
      {description && <meta property="og:description" content={description} />}
      <meta property="og:title" content={title} />
      <meta property="og:type" content={article ? 'article' : 'website'} />
      <meta property="og:url" content={url} />
      <meta property="og:site_name" content={site} />
      {image && <meta property="og:image" content={origin + image} />}
      <meta name="twitter:card" content={image ? 'summary_large_image' : 'summary'} />
      {data?.map((x) => <script type="application/ld+json">{raw(JSON.stringify({ '@context': 'https://schema.org', ...x }).replaceAll('<', '\\u003c'))}</script>)}
    </>
  )
}
