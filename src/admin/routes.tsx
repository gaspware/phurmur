import type { Child } from 'hono/jsx'
import { t } from '../core/i18n.ts'
import { mailReady, sendMail } from '../core/mail.ts'
import type { Group, PermissionDef } from '../core/permissions.ts'
import { formatLinks, isColour, parseLinks } from '../core/settings.ts'
import { capabilities } from '../extensions/manifest.ts'
import { listSections, findSection, slugify } from '../forum/queries.ts'
import { callbackUrl, outsideReady } from '../members/outside.ts'
import { validEmail } from '../members/queries.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Check, Field, Notice, Problem, Time } from '../web/parts.tsx'

// PostgreSQL 18 answers 23001 where older versions answer 23503.
const isForeignKey = (err: unknown) => ['23503', '23001'].includes((err as { code?: string }).code ?? '')

export function adminRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql, permissions } = forum

  app.use('/admin/*', async (c, next) => {
    // Hidden rather than refused, for members as well as visitors.
    if (!c.var.who.isAdmin) return web.notFound(c)
    await next()
  })

  const pages = () => [
    ['/admin', t('Look')], ['/admin/sections', t('Sections')], ['/admin/groups', t('Groups')], ['/admin/members', t('Members')],
    ['/admin/sign-in', t('Signing in')], ['/admin/mail', t('Email')], ['/admin/extensions', t('Extensions')],
  ] as const
  const show = (c: C, title: string, content: Child, problem?: string) => web.page(c, `${title} · ${t('Admin')}`, (
    <div class="admin">
      <nav aria-label={t('Admin')}>
        {pages().map(([href, label]) => (
          <a href={href} aria-current={c.req.path === href || (href !== '/admin' && c.req.path.startsWith(`${href}/`)) ? 'page' : undefined}>{label}</a>
        ))}
      </nav>
      <div>
        <h1>{title}</h1>
        <Problem text={problem} />
        {!problem && c.req.query('saved') !== undefined && <Notice text={t('Saved.')} />}
        {content}
      </div>
    </div>
  ), problem ? 400 : 200)
  const saved = (c: C, path: string) => c.redirect(`${path}?saved`, 303)

  // Look

  const lookPage = (c: C, v?: Record<string, string>, problem?: string) => {
    const s = forum.settings.all
    return show(c, t('Look'), (
      <form method="post" class="stack">
        <Field name="name" label={t('Forum name')} value={v?.name ?? s.name} required maxlength={60} />
        <Field name="accent" label={t('Accent colour')} type="color" value={v?.accent ?? s.accent} />
        <Field name="headerLinks" label={t('Header links, one per line')} rows={4} value={v?.headerLinks ?? formatLinks(s.headerLinks)} placeholder="Website | https://example.com" />
        <Field name="footerLinks" label={t('Footer links, one per line')} rows={4} value={v?.footerLinks ?? formatLinks(s.footerLinks)} placeholder="Privacy | https://example.com/privacy" />
        <button>{t('Save')}</button>
      </form>
    ), problem)
  }
  app.get('/admin', (c) => lookPage(c))
  app.post('/admin', async (c) => {
    const v = (await web.form(c)).values('name', 'accent', 'headerLinks', 'footerLinks')
    const header = parseLinks(v.headerLinks)
    const footer = parseLinks(v.footerLinks)
    if (!v.name || v.name.length > 60) return lookPage(c, v, t('Give the forum a name of at most 60 characters.'))
    if (!isColour(v.accent)) return lookPage(c, v, t('The accent colour must look like #a3324a.'))
    if ('error' in header) return lookPage(c, v, t('This header link doesn’t look right: {line}', { line: header.error }))
    if ('error' in footer) return lookPage(c, v, t('This footer link doesn’t look right: {line}', { line: footer.error }))
    await forum.settings.save(sql, { name: v.name, accent: v.accent.toLowerCase(), headerLinks: header.links, footerLinks: footer.links })
    return saved(c, '/admin')
  })

  // Permissions, for the whole forum or one section

  const editable = () => permissions.groups.filter((g) => g.system !== 'admins')
  const PermissionTable = ({ defs, section }: { defs: PermissionDef[]; section: string | null }) => (
    <div class="scroll">
      <table>
        <thead><tr><th>{t('Group')}</th>{defs.map((d) => <th>{d.label}</th>)}</tr></thead>
        <tbody>
          {editable().map((g) => (
            <tr>
              <th>{g.name}</th>
              {defs.map((d) => {
                const rule = permissions.rule(g.id, section, d.id)
                // What applies when this place has no rule of its own.
                const result = permissions.groupCan(g, d.id, section) ? t('yes') : t('no')
                return (
                  <td>
                    <select name={`${g.id}/${d.id}`} aria-label={`${g.name}: ${d.label}`}>
                      <option value="" selected={rule === undefined}>
                        {rule === undefined ? t('Default ({result})', { result }) : t('Default')}
                      </option>
                      <option value="yes" selected={rule === true}>{t('Yes')}</option>
                      <option value="no" selected={rule === false}>{t('No')}</option>
                    </select>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
  const savePermissions = async (c: C, defs: PermissionDef[], section: string | null) => {
    const f = await web.form(c)
    await sql.begin(async (tx) => {
      for (const g of editable()) for (const d of defs) {
        const key = `${g.id}/${d.id}`
        if (f.has(key)) await permissions.set(tx, g.id, section, d.id, { yes: true, no: false }[f.get(key)] ?? null)
      }
    })
    await permissions.load(sql)
  }
  const defs = (scope?: 'section') => [...permissions.defs.values()].filter((d) => !scope || d.scope === scope)

  // Sections

  const SectionFields = ({ v, sections, self }: { v: Record<string, string>; sections: { id: string; name: string; parentId: string | null }[]; self?: string }) => (
    <>
      <Field name="name" label={t('Name')} value={v.name} required maxlength={60} />
      <Field name="description" label={t('Description')} value={v.description} maxlength={200} />
      <label for="parent">{t('Inside')}</label>
      <select id="parent" name="parent">
        <option value="">{t('Nothing, it is a main section')}</option>
        {sections.filter((s) => !s.parentId && s.id !== self).map((s) => <option value={s.id} selected={v.parent === s.id}>{s.name}</option>)}
      </select>
      <Field name="position" label={t('Place in the list')} type="number" value={v.position} help={t('Lower numbers come first.')} />
    </>
  )
  type SectionInput = Record<'name' | 'description' | 'parent' | 'position', string>
  const sectionProblem = async (v: SectionInput, self?: string) => {
    const all = await listSections(sql)
    const slug = slugify(v.name)
    return !slug || v.name.length > 60 ? t('Give the section a name with at least one letter a–z or a number, at most 60 characters.')
      : v.description.length > 200 ? t('The description is too long.')
      : !/^-?\d{0,6}$/.test(v.position) ? t('The place must be a number.')
      : all.some((s) => s.slug === slug && s.id !== self) ? t('There is already a section with that name.')
      : v.parent && !all.some((s) => s.id === v.parent && !s.parentId && s.id !== self) ? t('That section can’t hold others.')
      : v.parent && all.some((s) => s.parentId === self) && self ? t('This section holds others, so it can’t be inside one.')
      : undefined
  }

  const sectionsPage = async (c: C, v: Record<string, string> = {}, problem?: string) => {
    const all = await listSections(sql)
    return show(c, t('Sections'), (
      <>
        <ul>
          {all.filter((s) => !s.parentId).map((s) => (
            <li>
              <a href={`/admin/sections/${s.id}`}>{s.name}</a>
              {all.some((x) => x.parentId === s.id) && (
                <ul>{all.filter((x) => x.parentId === s.id).map((x) => <li><a href={`/admin/sections/${x.id}`}>{x.name}</a></li>)}</ul>
              )}
            </li>
          ))}
        </ul>
        <h2>{t('New section')}</h2>
        <form method="post" class="stack"><SectionFields v={v} sections={all} /><button>{t('Add section')}</button></form>
      </>
    ), problem)
  }
  app.get('/admin/sections', (c) => sectionsPage(c))
  app.post('/admin/sections', async (c) => {
    const v = (await web.form(c)).values('name', 'description', 'parent', 'position')
    const problem = await sectionProblem(v)
    if (problem) return sectionsPage(c, v, problem)
    await sql`INSERT INTO sections (slug, name, description, parent_id, position)
      VALUES (${slugify(v.name)}, ${v.name}, ${v.description}, ${v.parent || null},
        ${v.position ? Number(v.position) : sql`(SELECT coalesce(max(position), 0) + 1 FROM sections)`})`
    await permissions.load(sql)
    return saved(c, '/admin/sections')
  })

  const sectionPage = async (c: C, id: string, v?: Record<string, string>, problem?: string) => {
    const s = await findSection(sql, { id })
    if (!s) return web.notFound(c)
    return show(c, s.name, (
      <>
        <form method="post" class="stack">
          <SectionFields self={s.id} sections={await listSections(sql)}
            v={v ?? { name: s.name, description: s.description, parent: s.parentId ?? '', position: String(s.position) }} />
          <button>{t('Save')}</button>
        </form>
        <h2>{t('Who can do what')}</h2>
        <p>{t('Default follows the section above this one, or the setting under Groups.')}</p>
        <form method="post" action={`/admin/sections/${s.id}/permissions`}>
          <PermissionTable defs={defs('section')} section={s.id} />
          <button class="button">{t('Save permissions')}</button>
        </form>
        <h2>{t('Remove')}</h2>
        <form method="post" action={`/admin/sections/${s.id}/remove`}>
          <p>{t('Only an empty section can be removed.')}</p>
          <button class="button quiet">{t('Remove section')}</button>
        </form>
      </>
    ), problem)
  }
  app.get(`/admin/sections/:id${ID}`, (c) => sectionPage(c, c.req.param('id')))
  app.post(`/admin/sections/:id${ID}`, async (c) => {
    const id = c.req.param('id')
    const v = (await web.form(c)).values('name', 'description', 'parent', 'position')
    const problem = await sectionProblem(v, id)
    if (problem) return sectionPage(c, id, v, problem)
    await sql`UPDATE sections SET slug = ${slugify(v.name)}, name = ${v.name}, description = ${v.description},
      parent_id = ${v.parent || null}, position = ${Number(v.position)} WHERE id = ${id}`
    await permissions.load(sql)
    return saved(c, `/admin/sections/${id}`)
  })
  app.post(`/admin/sections/:id${ID}/permissions`, async (c) => {
    const id = c.req.param('id')
    if (!(await findSection(sql, { id }))) return web.notFound(c)
    await savePermissions(c, defs('section'), id)
    return saved(c, `/admin/sections/${id}`)
  })
  app.post(`/admin/sections/:id${ID}/remove`, async (c) => {
    const id = c.req.param('id')
    try {
      await sql`DELETE FROM sections WHERE id = ${id}`
    } catch (err) {
      if (!isForeignKey(err)) throw err
      return sectionPage(c, id, undefined, t('Move or remove what is in this section first.'))
    }
    await permissions.load(sql)
    return saved(c, '/admin/sections')
  })

  // Groups

  const groupsPage = (c: C, problem?: string) => show(c, t('Groups'), (
    <>
      <p>{t('A member can do something when any of their groups allows it. Admins can do everything.')}</p>
      <form method="post" action="/admin/groups/permissions">
        <PermissionTable defs={defs()} section={null} />
        <button class="button">{t('Save permissions')}</button>
      </form>
      <h2>{t('Your own groups')}</h2>
      <ul>
        {permissions.groups.filter((g) => !g.system).map((g) => (
          <li>
            <form method="post" action={`/admin/groups/${g.id}/remove`} class="row">{g.name} <button class="link">{t('Remove')}</button></form>
          </li>
        ))}
      </ul>
      <form method="post" class="stack">
        <Field name="name" label={t('New group')} required maxlength={40} />
        <button>{t('Add group')}</button>
      </form>
    </>
  ), problem)
  app.get('/admin/groups', (c) => groupsPage(c))
  app.post('/admin/groups', async (c) => {
    const name = (await web.form(c)).get('name')
    if (!name || name.length > 40) return groupsPage(c, t('Give the group a name of at most 40 characters.'))
    if (permissions.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) return groupsPage(c, t('There is already a group with that name.'))
    await sql`INSERT INTO groups (name, position) VALUES (${name}, 10)`
    await permissions.load(sql)
    return saved(c, '/admin/groups')
  })
  app.post('/admin/groups/permissions', async (c) => {
    await savePermissions(c, defs(), null)
    return saved(c, '/admin/groups')
  })
  app.post(`/admin/groups/:id${ID}/remove`, async (c) => {
    await sql`DELETE FROM groups WHERE id = ${c.req.param('id')} AND system IS NULL`
    await permissions.load(sql)
    return saved(c, '/admin/groups')
  })

  // Members

  type Row = { id: string; username: string; email: string; createdAt: Date; confirmed: boolean; groups: string[] }
  const memberColumns = sql`id, username, email, created_at AS "createdAt", email_confirmed_at IS NOT NULL AS confirmed,
    ARRAY(SELECT group_id FROM user_groups WHERE user_id = users.id) AS groups`
  const joinable = () => permissions.groups.filter((g) => g.system !== 'guests' && g.system !== 'members')
  const groupNames = (row: Row, groups: Group[]) => groups.filter((g) => row.groups.includes(g.id)).map((g) => g.name).join(', ')

  app.get('/admin/members', async (c) => {
    const search = c.req.query('q')?.trim() ?? ''
    const rows = await sql<Row[]>`SELECT ${memberColumns} FROM users
      WHERE strpos(lower(username), lower(${search})) > 0 OR strpos(lower(email), lower(${search})) > 0
      ORDER BY id DESC LIMIT 50`
    return show(c, t('Members'), (
      <>
        <form class="stack"><Field name="q" label={t('Find by username or email')} value={search} /><button>{t('Search')}</button></form>
        <div class="scroll">
          <table>
            <thead><tr><th>{t('Username')}</th><th>{t('Email')}</th><th>{t('Joined')}</th><th>{t('Groups')}</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr>
                  <td><a href={`/admin/members/${m.id}`}>{m.username}</a></td>
                  <td>{m.email}{!m.confirmed && ` (${t('not confirmed')})`}</td>
                  <td><Time at={m.createdAt} day /></td>
                  <td>{groupNames(m, joinable())}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 50 && <p class="meta">{t('Only the newest 50 are shown. Search to find others.')}</p>}
      </>
    ))
  })

  const memberPage = async (c: C, id: string, problem?: string) => {
    const [m] = await sql<Row[]>`SELECT ${memberColumns} FROM users WHERE id = ${id}`
    if (!m) return web.notFound(c)
    return show(c, m.username, (
      <>
        <p>{m.email}</p>
        <form method="post" class="stack">
          {joinable().map((g) => <Check name={`group-${g.id}`} label={g.name} checked={m.groups.includes(g.id)} />)}
          <button>{t('Save groups')}</button>
        </form>
      </>
    ), problem)
  }
  app.get(`/admin/members/:id${ID}`, (c) => memberPage(c, c.req.param('id')))
  app.post(`/admin/members/:id${ID}`, async (c) => {
    const id = c.req.param('id')
    const f = await web.form(c)
    const wanted = joinable().filter((g) => f.has(`group-${g.id}`)).map((g) => g.id)
    const ok = await sql.begin(async (tx) => {
      const [admins] = await tx<{ id: string }[]>`SELECT id FROM groups WHERE system = 'admins' FOR UPDATE`
      if (!(await tx`SELECT 1 FROM users WHERE id = ${id}`).length) return true
      const others = await tx`SELECT 1 FROM user_groups WHERE group_id = ${admins!.id} AND user_id <> ${id} LIMIT 1`
      if (!wanted.includes(admins!.id) && !others.length) return false
      await tx`DELETE FROM user_groups WHERE user_id = ${id}`
      for (const g of wanted) await tx`INSERT INTO user_groups (user_id, group_id) VALUES (${id}, ${g})`
      return true
    })
    return ok ? saved(c, `/admin/members/${id}`) : memberPage(c, id, t('The forum needs at least one admin.'))
  })

  // Signing in

  const signInPage = (c: C, v?: Record<string, string>, problem?: string) => {
    const s = forum.settings.all
    return show(c, t('Signing in'), (
      <form method="post" class="stack">
        <h2>{t('With email')}</h2>
        <Check name="signUp" label={t('People can create an account with their email address')} checked={v ? v.signUp === 'yes' : s.signUp} />
        {!mailReady(s) && <p class="meta">{t('Starts working once sending email is set up.')}</p>}
        <h2>{t('With an outside account service')}</h2>
        <p>{t('Works with any service that supports OpenID Connect. Give it this return address:')} <code>{callbackUrl(forum)}</code></p>
        <Field name="oidcIssuer" label={t('Address of the service (issuer)')} value={v?.oidcIssuer ?? s.oidcIssuer} help={t('Leave empty to turn this off.')} placeholder="https://accounts.example.com" />
        <Field name="oidcClientId" label={t('Client ID')} value={v?.oidcClientId ?? s.oidcClientId} />
        <Field name="oidcClientSecret" label={t('Client secret')} type="password" autocomplete="off" help={s.oidcClientSecret ? t('Saved. Leave empty to keep it.') : undefined} />
        <Field name="oidcLabel" label={t('Name shown on the button')} value={v?.oidcLabel ?? s.oidcLabel} maxlength={40} />
        <Check name="oidcOnly" label={t('This is the only way to sign in')} checked={v ? v.oidcOnly === 'yes' : s.oidcOnly} />
        <button>{t('Save')}</button>
      </form>
    ), problem)
  }
  app.get('/admin/sign-in', (c) => signInPage(c))
  app.post('/admin/sign-in', async (c) => {
    const f = await web.form(c)
    const v = f.values('signUp', 'oidcIssuer', 'oidcClientId', 'oidcLabel', 'oidcOnly')
    const issuer = v.oidcIssuer && URL.canParse(v.oidcIssuer) ? new URL(v.oidcIssuer) : null
    const local = issuer?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(issuer.hostname)
    if (v.oidcIssuer && issuer?.protocol !== 'https:' && !local) return signInPage(c, v, t('The address of the service must start with https://.'))
    if (v.oidcIssuer && !v.oidcClientId) return signInPage(c, v, t('The service needs a client ID.'))
    if (v.oidcOnly && !v.oidcIssuer) return signInPage(c, v, t('Fill in the service before making it the only way in.'))
    // Without this check an admin could lock everyone out, including themselves.
    const [mine] = await sql`SELECT 1 FROM outside_accounts WHERE user_id = ${c.var.who.user!.id}`
    if (v.oidcOnly && (!mine || !outsideReady(forum) || v.oidcIssuer !== forum.settings.all.oidcIssuer)) {
      return signInPage(c, v, t('First save the service, connect your own account to it under Account, and then turn this on.'))
    }
    const secret = f.keep('oidcClientSecret')
    await forum.settings.save(sql, {
      signUp: v.signUp === 'yes', oidcIssuer: v.oidcIssuer, oidcClientId: v.oidcClientId, oidcLabel: v.oidcLabel.slice(0, 40),
      oidcOnly: v.oidcOnly === 'yes', ...(secret ? { oidcClientSecret: secret } : {}),
    })
    return saved(c, '/admin/sign-in')
  })

  // Email

  const mailPage = (c: C, v?: Record<string, string>, problem?: string) => {
    const s = forum.settings.all
    return show(c, t('Email'), (
      <>
        <p>{t('Needed for sign-ups and forgotten passwords. Your email service gives you these.')}</p>
        <form method="post" class="stack">
          <Field name="smtpHost" label={t('Mail server')} value={v?.smtpHost ?? s.smtpHost} placeholder="smtp.example.com" />
          <Field name="smtpPort" label={t('Port')} type="number" value={v?.smtpPort ?? s.smtpPort} help={t('Usually 587, or 465.')} />
          <Field name="smtpUser" label={t('Username')} value={v?.smtpUser ?? s.smtpUser} autocomplete="off" />
          <Field name="smtpPassword" label={t('Password')} type="password" autocomplete="off" help={s.smtpPassword ? t('Saved. Leave empty to keep it.') : undefined} />
          <Field name="mailFrom" label={t('Send from')} type="email" value={v?.mailFrom ?? s.mailFrom} placeholder="forum@example.com" />
          <button>{t('Save')}</button>
        </form>
        {mailReady(s) && (
          <form method="post" action="/admin/mail/test">
            <h2>{t('Try it')}</h2>
            <button class="button">{t('Send a test to {email}', { email: c.var.who.user!.email })}</button>
          </form>
        )}
      </>
    ), problem)
  }
  app.get('/admin/mail', (c) => mailPage(c))
  app.post('/admin/mail', async (c) => {
    const f = await web.form(c)
    const v = f.values('smtpHost', 'smtpPort', 'smtpUser', 'mailFrom')
    const port = Number(v.smtpPort)
    if (v.smtpHost && !/^[A-Za-z0-9.-]+$/.test(v.smtpHost)) return mailPage(c, v, t('The mail server must be a name such as smtp.example.com.'))
    if (!Number.isInteger(port) || port < 1 || port > 65535) return mailPage(c, v, t('The port must be a number, usually 587.'))
    if (v.smtpHost && !validEmail(v.mailFrom)) return mailPage(c, v, t('Fill in the address to send from.'))
    // A new server must not be sent the old server's password.
    const moved = v.smtpHost !== forum.settings.all.smtpHost
    const password = f.keep('smtpPassword')
    await forum.settings.save(sql, {
      smtpHost: v.smtpHost, smtpPort: port, smtpUser: v.smtpUser, mailFrom: v.mailFrom,
      ...(password || moved ? { smtpPassword: password } : {}),
    })
    return saved(c, '/admin/mail')
  })
  app.post('/admin/mail/test', async (c) => {
    const { name } = forum.settings.all
    try {
      await sendMail(forum.settings.all, {
        to: c.var.who.user!.email, subject: t('Test from {name}', { name }), text: t('Sending email works.'),
      })
    } catch (err) {
      return mailPage(c, undefined, t('The mail server said: {error}', { error: err instanceof Error ? err.message : String(err) }))
    }
    return web.message(c, 200, t('Sent'), t('Check that the message arrives, and that it isn’t in the spam folder.'))
  })

  // Extensions

  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))
  const State = ({ x }: { x: { enabled: boolean; running: boolean } }) => (
    <span class="tag">{x.running ? t('On') : x.enabled ? t('Not running') : t('Off')}</span>
  )
  const extensionsPage = async (c: C, problem?: string) => {
    const list = await forum.ext.list()
    return show(c, t('Extensions'), (
      <>
        {forum.config.safeMode && <Notice text={t('Phurmur runs in safe mode, so all extensions are off.')} />}
        <ul class="list">
          {list.map((x) => (
            <li>
              <div>
                <h2><a href={`/admin/extensions/${x.manifest.id}`}>{x.manifest.name}</a> <State x={x} /></h2>
                <p>{x.manifest.description}</p>
                {x.error && <Problem text={x.error} />}
              </div>
              <p class="meta">{x.manifest.version}{x.bundled && <><br />{t('Comes with Phurmur')}</>}</p>
            </li>
          ))}
        </ul>
        <h2>{t('Install or update from a file')}</h2>
        <p>{t('An extension runs with full access to the forum. Only install ones from people you trust.')}</p>
        <form method="post" action="/admin/extensions/install" enctype="multipart/form-data" class="stack">
          <label for="file">{t('Zip file')}</label>
          <input id="file" name="file" type="file" accept=".zip" required />
          <button>{t('Install')}</button>
        </form>
      </>
    ), problem)
  }
  app.get('/admin/extensions', (c) => extensionsPage(c))
  app.post('/admin/extensions/install', async (c) => {
    const file = (await web.form(c)).file('file')
    if (!file) return extensionsPage(c, t('Choose a zip file.'))
    try {
      const { id } = await forum.ext.install(new Uint8Array(await file.arrayBuffer()))
      return c.redirect(`/admin/extensions/${id}`, 303)
    } catch (err) {
      return extensionsPage(c, errorText(err))
    }
  })

  const extensionPage = async (c: C, id: string, problem?: string) => {
    const x = (await forum.ext.list()).find((e) => e.manifest.id === id)
    if (!x) return web.notFound(c)
    const { manifest: m } = x
    const log = await sql<{ at: Date; message: string }[]>`
      SELECT at, message FROM log WHERE source = ${`extension ${id}`} ORDER BY id DESC LIMIT 20`
    return show(c, m.name, (
      <>
        <p>{m.description}</p>
        <p class="meta">{m.version} <State x={x} /></p>
        <Problem text={x.error} />
        <h2>{t('What it may do')}</h2>
        <ul>
          <li>{t('Read the forum and change how pages look')}</li>
          {m.capabilities.map((k) => <li>{t(capabilities[k])}{k === 'http' && `: ${m.hosts.join(', ')}`}</li>)}
        </ul>
        <div class="row">
          {(!x.enabled || !x.running) && (
            <form method="post" action={`/admin/extensions/${id}/on`}><button class="button">{t('Allow this and turn on')}</button></form>
          )}
          {x.enabled && <form method="post" action={`/admin/extensions/${id}/off`}><button class="button quiet">{t('Turn off')}</button></form>}
        </div>
        {m.settings.length > 0 && (
          <>
            <h2>{t('Settings')}</h2>
            <form method="post" action={`/admin/extensions/${id}/settings`} class="stack">
              {m.settings.map((f) => {
                const value = x.settings[f.key]
                if (f.type === 'checkbox') return <Check name={f.key} label={f.label} checked={value === true} />
                if (f.type === 'select') {
                  return (
                    <>
                      <label for={f.key}>{f.label}</label>
                      <select id={f.key} name={f.key}>{f.options!.map((o) => <option selected={o === value}>{o}</option>)}</select>
                    </>
                  )
                }
                if (f.type === 'secret') {
                  return <Field name={f.key} label={f.label} type="password" autocomplete="off" help={value ? t('Saved. Leave empty to keep it.') : f.help} />
                }
                return <Field name={f.key} label={f.label} value={String(value)} help={f.help} rows={f.type === 'textarea' ? 5 : undefined} type={f.type} />
              })}
              <button>{t('Save')}</button>
            </form>
          </>
        )}
        {log.length > 0 && (
          <>
            <h2>{t('Log')}</h2>
            <ul class="log">{log.map((l) => <li><Time at={l.at} /> {l.message}</li>)}</ul>
          </>
        )}
        <h2>{t('Remove')}</h2>
        <form method="post" action={`/admin/extensions/${id}/remove`} class="stack">
          <Check name="sure" label={t('Also delete everything this extension has stored')} checked={false} />
          <button class="quiet">{t('Remove extension')}</button>
        </form>
      </>
    ), problem)
  }
  app.get('/admin/extensions/:id', (c) => extensionPage(c, c.req.param('id')))
  app.post('/admin/extensions/:id/:action', async (c) => {
    const { id, action } = c.req.param()
    const x = (await forum.ext.list()).find((e) => e.manifest.id === id)
    if (!x) return web.notFound(c)
    const f = await web.form(c)
    if (action === 'on') await forum.ext.enable(id)
    else if (action === 'off') await forum.ext.disable(id)
    else if (action === 'settings') {
      const values: Record<string, unknown> = {}
      for (const s of x.manifest.settings) {
        const text = s.type === 'secret' ? f.keep(s.key) : f.get(s.key)
        if (s.type === 'secret' && !text) continue
        if (s.type === 'number' && !Number.isFinite(Number(text || 'x'))) return extensionPage(c, id, t('{field} must be a number.', { field: s.label }))
        if (s.type === 'select' && !s.options!.includes(text)) return extensionPage(c, id, t('Choose one of the options for {field}.', { field: s.label }))
        values[s.key] = s.type === 'checkbox' ? f.has(s.key) : s.type === 'number' ? Number(text) : text
      }
      await forum.ext.saveSettings(id, values)
    } else if (action === 'remove') {
      if (!f.has('sure')) return extensionPage(c, id, t('Tick the box to confirm. What the extension has stored can’t be brought back.'))
      await forum.ext.uninstall(id)
      return saved(c, '/admin/extensions')
    } else return web.notFound(c)
    return c.redirect(`/admin/extensions/${id}`, 303)
  })
}
