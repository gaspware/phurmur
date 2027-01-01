import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context, Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { html } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { View } from '../blocks/render.tsx'
import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import { createLimiter, oneNetwork } from '../core/limit.ts'
import type { SlotContext, Topic } from '../extensions/api.ts'
import { needsSecond } from '../members/two-step.ts'
import { createSession, createToken, endSession, SESSION_DAYS, type SessionUser } from '../members/queries.ts'
import type { Draft } from '../themes/store.ts'
import { pageParts } from './layout.tsx'

export type Who = {
  user: SessionUser | null
  isAdmin: boolean
  can: (permission: string, sectionId?: string | null) => boolean
}
export type Env = { Variables: {
  who: Who
  /** Set while the layout editor shows this page with unsaved changes. */
  draft?: Draft
  asGuest?: boolean
} }
export type C = Context<Env>
export type App = Hono<Env>
type Status = 200 | 400 | 401 | 403 | 404 | 413 | 429 | 500

/** A path parameter that is a database id. */
export const ID = '{[1-9][0-9]{0,17}}'

export const slotContext = (forum: Forum, c: C, topic: Topic | null = null) => (extension: string): SlotContext => {
  const { user, can } = c.var.who
  return {
    member: user && { id: user.id, username: user.username, createdAt: user.createdAt, avatar: user.avatar },
    admin: c.var.who.isAdmin,
    can: (permission, sectionId) => can(forum.ext.permissionName(extension, permission), sectionId),
    topic,
  }
}

/** What every page needs to answer a request. */
export function createWeb(forum: Forum) {
  const { config } = forum
  const https = config.origin.startsWith('https:')
  const cookieName = (name: string) => (https ? `__Host-${name}` : name)
  const cookieOptions = { path: '/', httpOnly: true, secure: https, sameSite: 'Lax' } as const

  const web = {
    forum,
    limits: {
      signIn: createLimiter(10, 15 * 60_000),
      mail: createLimiter(5, 60 * 60_000),
      post: createLimiter(10, 60_000),
      report: createLimiter(10, 60 * 60_000),
      upload: createLimiter(30, 60 * 60_000),
      search: createLimiter(30, 60_000),
      suggest: createLimiter(200, 60_000),
      passkey: createLimiter(40, 15 * 60_000),
      conversation: createLimiter(20, 60 * 60_000),
      data: createLimiter(5, 60 * 60_000),
      api: createLimiter(120, 60_000),
    },

    cookie: {
      get: (c: C, name: string) => getCookie(c, cookieName(name)),
      set: (c: C, name: string, value: string, seconds: number) =>
        setCookie(c, cookieName(name), value, { ...cookieOptions, maxAge: seconds }),
      clear: (c: C, name: string) => setCookie(c, cookieName(name), '', { ...cookieOptions, maxAge: 0 }),
    },

    /** The sections this person can see. */
    viewable: (c: C) => forum.permissions.sections.filter((id) => c.var.who.can('section.view', id)),
    /** The sections this person moderates. Moderating a section they can't see gives nothing. */
    moderated: (c: C) => (c.var.who.user ? forum.permissions.sections.filter((id) => c.var.who.can('section.view', id) && c.var.who.can('moderate', id)) : []),

    /** Signs someone in, replacing the session this browser had. */
    async startSession(c: C, userId: string) {
      const old = web.cookie.get(c, 'session')
      if (old) await endSession(forum.sql, old)
      web.cookie.set(c, 'session', await createSession(forum.sql, userId), SESSION_DAYS * 86_400)
    },

    /** After the first step of signing in: to the second one for those who have it, or straight in. */
    async enter(c: C, userId: string, next: string) {
      if (!(await needsSecond(forum.sql, userId))) {
        await web.startSession(c, userId)
        return c.redirect(next, 303)
      }
      web.cookie.set(c, 'second', await createToken(forum.sql, 'second', 10, userId, { next }), 600)
      return c.redirect('/sign-in/second', 303)
    },

    /** Who attempts are counted for. */
    address: (c: C): string => oneNetwork(web.ip(c)),
    ip(c: C): string {
      // The last entry is the one our own proxy added. Earlier ones can be made up.
      const forwarded = config.trustProxy && c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
      return forwarded || getConnInfo(c).remote.address || 'unknown'
    },

    /** A whole page. The view says which layout surrounds the content; without one there is only the header and footer. */
    page: async (c: C, title: string | null, content: Child, status: Status = 200, view: View = { page: null }) => {
      if (status === 200 && c.req.method === 'GET' && !c.req.path.startsWith('/admin') && !c.get('draft')) forum.stats.seen(c.req.header('user-agent'))
      return c.html(html`<!doctype html>${await pageParts(web, c, title, content, view)}`, status)
    },
    message: (c: C, status: Status, title: string, text: string) =>
      web.page(c, title, <><h1>{title}</h1><p>{text}</p><p><a href="/">{t('Go to the front page')}</a></p></>, status),
    notFound: (c: C) => web.message(c, 404, t('Page not found'), t('It may have been moved or removed.')),
    tooMany: (c: C) => web.message(c, 429, t('Too many attempts'), t('Wait a while and try again.')),
    toSignIn: (c: C) => c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`),

    /** Text fields of a form. get trims; keep doesn't, for passwords. */
    async form(c: C) {
      const data = await c.req.parseBody()
      const keep = (key: string) => (typeof data[key] === 'string' ? data[key].replaceAll('\r\n', '\n').replaceAll('\0', '') : '')
      return {
        get: (key: string) => keep(key).trim(),
        keep,
        has: (key: string) => key in data,
        file: (key: string) => (data[key] instanceof File ? data[key] : null),
        /** The named fields, trimmed, to show the form again. */
        values: <K extends string>(...keys: K[]) => Object.fromEntries(keys.map((k) => [k, keep(k).trim()])) as Record<K, string>,
        all: () => Object.fromEntries(Object.keys(data).filter((k) => typeof data[k] === 'string').map((k) => [k, keep(k)])),
      }
    },

    pageNumber(c: C): number {
      const n = Number(c.req.query('page') ?? 1)
      return Number.isInteger(n) && n > 0 && n < 1e6 ? n : 1
    },

    /** Only paths on this forum, so a sign-in link can't send people elsewhere. */
    localPath(next: string | undefined): string {
      if (!next?.startsWith('/') || !URL.canParse(next, config.origin)) return '/'
      const url = new URL(next, config.origin)
      // A path such as /.//example.com becomes //example.com, which is another site.
      return url.origin === config.origin && !url.pathname.startsWith('//') ? url.pathname + url.search : '/'
    },

    /** The visitor as an extension sees them. */
    slotContext: (c: C, topic: Topic | null = null) => slotContext(forum, c, topic),
  }
  return web
}
export type Web = ReturnType<typeof createWeb>
