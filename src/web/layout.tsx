import type { Child } from 'hono/jsx'
import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import type { Link } from '../core/settings.ts'
import type { Who } from './context.tsx'
import { version } from './version.ts'

const Links = ({ links }: { links: Link[] }) => <>{links.map((l) => <a href={l.url}>{l.label}</a>)}</>

export const Layout = (props: { forum: Forum; who: Who; path: string; title: string | null; children?: Child }) => {
  const { forum, who: { user, isAdmin }, title } = props
  const settings = forum.settings.all
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{title ? `${title} · ${settings.name}` : settings.name}</title>
        <link rel="stylesheet" href={`/style.css?v=${version}`} />
        <link rel="stylesheet" href={`/brand.css?v=${settings.accent.slice(1)}`} />
        {forum.ext.styles.map((href) => <link rel="stylesheet" href={href} />)}
        {forum.ext.scripts.map((src) => <script type="module" src={src}></script>)}
      </head>
      <body>
        <a class="skip" href="#main">{t('Skip to content')}</a>
        <header class="bar">
          <div class="wrap">
            <a class="brand" href="/">{settings.name}</a>
            <nav aria-label={t('Main')}><Links links={settings.headerLinks} /></nav>
            <div class="account">
              {user ? (
                <>
                  <a href={`/u/${encodeURIComponent(user.username)}`}>{user.username}</a>
                  <a href="/account">{t('Account')}</a>
                  {isAdmin && <a href="/admin">{t('Admin')}</a>}
                  <form method="post" action="/sign-out"><button class="plain">{t('Sign out')}</button></form>
                </>
              ) : (
                <a href={`/sign-in?next=${encodeURIComponent(props.path)}`}>{t('Sign in')}</a>
              )}
            </div>
          </div>
        </header>
        <main id="main" class="wrap">{props.children}</main>
        <footer class="wrap">
          <Links links={settings.footerLinks} />
          <span>{t('Runs on Phurmur')}</span>
        </footer>
      </body>
    </html>
  )
}
