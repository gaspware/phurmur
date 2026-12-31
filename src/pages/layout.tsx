import type { Child } from 'hono/jsx'
import type { User } from '../auth.ts'
import type { Link, Settings } from '../settings.ts'

export type View = { settings: Settings; user: User | null; path: string; version: string }

const Links = ({ links }: { links: Link[] }) => <>{links.map((l) => <a href={l.url}>{l.label}</a>)}</>

export const Layout = ({ view, title, children }: { view: View; title?: string; children?: Child }) => {
  const { settings, user } = view
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{title ? `${title} · ${settings.name}` : settings.name}</title>
        <link rel="stylesheet" href={`/style.css?v=${view.version}`} />
        <link rel="stylesheet" href={`/brand.css?v=${settings.accent.slice(1)}`} />
      </head>
      <body>
        <a class="skip" href="#main">Skip to content</a>
        <header class="bar">
          <div class="wrap">
            <a class="brand" href="/">{settings.name}</a>
            <nav aria-label="Main"><Links links={settings.headerLinks} /></nav>
            <div class="account">
              {user ? (
                <>
                  <span>{user.username}</span>
                  {user.role === 'admin' && <a href="/admin">Admin</a>}
                  <form method="post" action="/sign-out"><button class="plain">Sign out</button></form>
                </>
              ) : (
                <a href={`/sign-in?next=${encodeURIComponent(view.path)}`}>Sign in</a>
              )}
            </div>
          </div>
        </header>
        <main id="main" class="wrap">{children}</main>
        <footer class="wrap">
          <Links links={settings.footerLinks} />
          <span>Runs on Phurmur</span>
        </footer>
      </body>
    </html>
  )
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
export const Time = ({ at }: { at: Date }) => (
  <time datetime={at.toISOString()}>{dateFormat.format(at)} UTC</time>
)

export const Problem = ({ text }: { text?: string }) => (text ? <p class="problem" role="alert">{text}</p> : null)

export const Pager = ({ path, page, pages }: { path: string; page: number; pages: number }) =>
  pages < 2 ? null : (
    <nav class="pager" aria-label="Pages">
      {page > 1 && <a rel="prev" href={`${path}?page=${page - 1}`}>Previous</a>}
      <span>Page {page} of {pages}</span>
      {page < pages && <a rel="next" href={`${path}?page=${page + 1}`}>Next</a>}
    </nav>
  )
