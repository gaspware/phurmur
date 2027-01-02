import type { Child } from 'hono/jsx'
import { t } from '../core/i18n.ts'
import type { C, Web } from '../web/context.tsx'
import { Notice, Problem } from '../web/parts.tsx'

/** What all admin pages share. */
export function createShell(web: Web) {
  const groups = (c: C) => [
    [t('Design'), [['/admin', t('Forum')], ['/admin/look', t('Look')], ['/admin/front', t('Front page')], ['/admin/layout', t('Layout')], ['/admin/pages', t('Pages')], ['/admin/images', t('Images')], ['/admin/themes', t('Themes')]]],
    [t('Community'), [['/admin/sections', t('Sections')], ['/admin/groups', t('Groups')], ['/admin/members', t('Members')], ['/admin/moderation', t('Moderation')], ['/admin/posts', t('Posts')], ['/admin/tags', t('Tags')], ['/admin/statistics', t('Statistics')]]],
    [t('Running it'), [
      ['/admin/sign-in', t('Signing in')], ['/admin/mail', t('Email')], ['/admin/search', t('Search and AI')], ['/admin/extensions', t('Extensions')],
      ['/admin/marketplace', t('Marketplace')], ['/admin/system', t('Updates and backups')],
    ]],
    ...(added(c).length ? [[t('From extensions'), added(c)] as const] : []),
  ] as const
  const added = (c: C) => web.forum.ext.links('admin', c.var.who.can).map((l) => [l.href, l.label] as const)
  return {
    show: (c: C, title: string, content: Child, problem?: string, status: 200 | 400 = problem ? 400 : 200) => web.page(c, `${title} · ${t('Admin')}`, (
      <div class="admin">
        <nav aria-label={t('Admin')}>
          {groups(c).map(([name, pages]) => (
            <div>
              <p class="meta">{name}</p>
              {pages.map(([href, label]) => (
                <a href={href} aria-current={c.req.path === href || (href !== '/admin' && c.req.path.startsWith(`${href}/`)) ? 'page' : undefined}>{label}</a>
              ))}
            </div>
          ))}
        </nav>
        <div>
          <h1>{title}</h1>
          {!web.forum.settings.all.guideDone && !c.req.path.startsWith('/admin/guide') && <p class="notice"><a href="/admin/guide">{t('Continue the setup guide')}</a></p>}
          <Problem text={problem} />
          {!problem && c.req.query('saved') !== undefined && <Notice text={t('Saved.')} />}
          {!problem && c.req.query('checked') !== undefined && <Notice text={t('Checked. What is new shows here.')} />}
          {content}
        </div>
      </div>
    ), status, { page: null, admin: true }),
    saved: (c: C, path: string) => c.redirect(`${path}?saved`, 303),
  }
}
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))
