import { inLanguage, t, tn } from '../core/i18n.ts'
import { mailReady, sendMail } from '../core/mail.ts'
import { groupName, type Group, type PermissionDef } from '../core/permissions.ts'
import { capabilities } from '../extensions/manifest.ts'
import { isIcon, sectionColours, SectionIcon } from '../forum/parts.tsx'
import { listSections, findSection, slugify, type SectionSummary } from '../forum/queries.ts'
import { NEWCOMER_POSTS } from '../moderation/check.ts'
import { updateLevels, usualLevels } from '../members/levels.ts'
import { deleteMember } from '../members/data.ts'
import { changeEmail, changeUsername, findAccount, validEmail, validUsername } from '../members/queries.ts'
import { tellChange } from '../members/security.tsx'
import { formatQuestions, parseQuestions } from '../members/spam.ts'
import { needsSecond, removeWay } from '../members/two-step.ts'
import { log } from '../moderation/queries.ts'
import { callbackUrl, findIssuer, outsideReady } from '../members/outside.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Icon } from '../web/icons.tsx'
import { version } from '../web/version.ts'
import { Check, Field, Notice, Problem, Time } from '../web/parts.tsx'
import { FromMarket, MarketLink } from './marketplace.tsx'
import { MAIL_IN, MailFields, MailInFields, saveMail, saveMailIn } from './mail.tsx'
import { mailInReady } from '../members/mail-in.ts'
import { createShell, errorText } from './shell.tsx'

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
  const { show, saved } = createShell(web)

  // Permissions, for the whole forum or one section

  const editable = () => permissions.groups.filter((g) => g.system !== 'admins')
  const PermissionTable = ({ defs, section }: { defs: PermissionDef[]; section: string | null }) => (
    <div class="scroll">
      <table>
        <thead><tr><th>{t('Group')}</th>{defs.map((d) => <th>{t(d.label)}</th>)}</tr></thead>
        <tbody>
          {editable().map((g) => (
            <tr>
              <th>{groupName(g)}</th>
              {defs.map((d) => {
                const rule = permissions.rule(g.id, section, d.id)
                // What applies when this place has no rule of its own.
                const result = permissions.groupCan(g, d.id, section) ? t('yes') : t('no')
                return (
                  <td>
                    <select name={`${g.id}/${d.id}`} aria-label={`${groupName(g)}: ${t(d.label)}`}>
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

  const colourNames = (): Record<(typeof sectionColours)[number], string> => ({
    red: t('Red'), orange: t('Orange'), yellow: t('Yellow'), green: t('Green'), teal: t('Teal'), blue: t('Blue'), purple: t('Purple'), pink: t('Pink'),
  })

  const SectionFields = ({ v, sections, self }: { v: Record<string, string>; sections: { id: string; name: string; parentId: string | null; extension: string | null }[]; self?: string }) => (
    <>
      <Field name="name" label={t('Name')} value={v.name} required maxlength={60} />
      <Field name="description" label={t('Description')} value={v.description} maxlength={200} />
      <label for="parent">{t('Inside')}</label>
      <select id="parent" name="parent">
        <option value="">{t('Nothing, it is a main section')}</option>
        {sections.filter((s) => !s.parentId && !s.extension && s.id !== self).map((s) => <option value={s.id} selected={v.parent === s.id}>{s.name}</option>)}
      </select>
      <Field name="icon" label={t('Icon')} value={v.icon} maxlength={30} placeholder="💡" help={t('One emoji or two letters. Optional.')} />
      <label for="colour">{t('Colour')}</label>
      <select id="colour" name="colour">
        <option value="">{t('The forum’s own')}</option>
        {Object.entries(colourNames()).map(([value, label]) => <option value={value} selected={v.colour === value}>{label}</option>)}
      </select>
    </>
  )
  const sectionFields = ['name', 'description', 'parent', 'icon', 'colour'] as const
  type SectionInput = Record<(typeof sectionFields)[number], string>
  const sectionProblem = async (v: SectionInput, self?: string) => {
    const all = await listSections(sql)
    const slug = slugify(v.name)
    return !slug || v.name.length > 60 ? t('Give the section a name with at least one letter a–z or a number, at most 60 characters.')
      : v.description.length > 200 ? t('The description is too long.')
      : !isIcon(v.icon) ? t('The icon must be one emoji or at most two letters.')
      : v.colour && !(sectionColours as readonly string[]).includes(v.colour) ? t('Choose a colour from the list.')
      : all.some((s) => s.slug === slug && s.id !== self) ? t('There is already a section with that name.')
      : v.parent && !all.some((s) => s.id === v.parent && !s.parentId && !s.extension && s.id !== self) ? t('That section can’t hold others.')
      : v.parent && all.some((s) => s.parentId === self) && self ? t('This section holds others, so it can’t be inside one.')
      : undefined
  }

  const sectionsPage = async (c: C, v: Record<string, string> = {}, problem?: string) => {
    const every = await listSections(sql)
    const all = every.filter((s) => !s.extension)
    const owned = every.filter((s) => s.extension)
    const Row = ({ s, at, of }: { s: SectionSummary; at: number; of: number }) => (
      <li class={s.parentId ? 'inside' : undefined} data-drag="" data-id={s.id} data-parent={s.parentId ?? ''} data-name={s.name}>
        <span class="grip" aria-hidden="true"></span>
        <SectionIcon section={s} />
        <div class="what"><a href={`/admin/sections/${s.id}`}>{s.name}</a></div>
        <form method="post" action={`/admin/sections/${s.id}/order`} class="row">
          <button class="icon" name="way" value="up" disabled={at === 0} aria-label={t('Move {block} up', { block: s.name })}><Icon name="up" /></button>
          <button class="icon" name="way" value="down" disabled={at === of - 1} aria-label={t('Move {block} down', { block: s.name })}><Icon name="down" /></button>
        </form>
      </li>
    )
    return show(c, t('Sections'), (
      <>
        <p>{t('How they are listed is under')} <a href="/admin/look">{t('Look')}</a>.</p>
        <p id="sections-help" hidden>{t('Drag a section to move it. Drop it on another one to put it inside.')}</p>
        <div id="sections">
        <ul class="list order">
          {all.filter((s) => !s.parentId).map((s, i, mains) => (
            <>
              <Row s={s} at={i} of={mains.length} />
              {all.filter((x) => x.parentId === s.id).map((x, j, inside) => <Row s={x} at={j} of={inside.length} />)}
            </>
          ))}
        </ul>
        </div>
        <p id="sections-status" role="status" data-undo={t('Undo')} data-failed={t('That didn’t work. Reload the page and try again.')} data-moved={t('{name} is moved.')}
          data-inside={t('{name} is now inside {parent}. Permissions set to Default follow that section, also who can see it.')}
          data-main={t('{name} is now a main section. Permissions set to Default follow Groups, also who can see it.')}></p>
        <script type="module" src={`/sections.js?v=${version}`}></script>
        {owned.length > 0 && (
          <details>
            <summary>{tn('{n} section belongs to an extension', '{n} sections belong to extensions', owned.length)}</summary>
            <ul>{owned.map((s) => <li><a href={`/admin/sections/${s.id}`}>{s.name}</a> <span class="meta">{s.extension}</span></li>)}</ul>
          </details>
        )}
        <h2>{t('New section')}</h2>
        <form method="post" class="stack"><SectionFields v={v} sections={all} /><button>{t('Add section')}</button></form>
      </>
    ), problem)
  }
  app.get('/admin/sections', (c) => sectionsPage(c))
  app.post('/admin/sections', async (c) => {
    const v = (await web.form(c)).values(...sectionFields)
    const problem = await sectionProblem(v)
    if (problem) return sectionsPage(c, v, problem)
    await sql`INSERT INTO sections (slug, name, description, parent_id, icon, colour, position)
      VALUES (${slugify(v.name)}, ${v.name}, ${v.description}, ${v.parent || null}, ${v.icon}, ${v.colour},
        (SELECT coalesce(max(position), 0) + 1 FROM sections))`
    await permissions.load(sql)
    return saved(c, '/admin/sections')
  })

  app.post(`/admin/sections/:id${ID}/order`, async (c) => {
    const id = c.req.param('id')
    const f = await web.form(c)
    const problem = await sql.begin(async (tx) => {
      // One at a time, so two admins moving things don't mix up the numbers.
      await tx`SELECT id FROM sections ORDER BY id FOR UPDATE`
      const all = (await listSections(tx)).filter((s) => !s.extension)
      const section = all.find((s) => s.id === id)
      if (!section) return t('That section is gone.')
      const inside = (parent: string | null) => all.filter((s) => s.parentId === parent).map((s) => s.id)
      let beside = inside(section.parentId)
      if (f.has('way')) {
        // One step, with the buttons.
        const at = beside.indexOf(id)
        const to = at + (f.get('way') === 'up' ? -1 : 1)
        if (to < 0 || to >= beside.length) return
        ;[beside[at], beside[to]] = [beside[to]!, beside[at]!]
      } else {
        // Anywhere, by dragging: inside a section or none, before another one there or last.
        const parent = f.get('parent') || null
        const before = f.get('before')
        if (parent && !all.some((s) => s.id === parent && !s.parentId && s.id !== id)) return t('That section can’t hold others.')
        if (parent && inside(id).length) return t('This section holds others, so it can’t be inside one.')
        beside = inside(parent).filter((x) => x !== id)
        const at = before ? beside.indexOf(before) : beside.length
        if (at < 0) return t('The sections have changed in the meantime. Try again.')
        beside.splice(at, 0, id)
        await tx`UPDATE sections SET parent_id = ${parent} WHERE id = ${id}`
      }
      // Main sections and those inside them are sorted apart, so their numbers may overlap.
      await tx`UPDATE sections s SET position = o.n FROM unnest(${beside}::bigint[]) WITH ORDINALITY o (id, n) WHERE o.id = s.id`
    })
    await permissions.load(sql)
    if (problem) return sectionsPage(c, {}, problem)
    return c.redirect('/admin/sections', 303)
  })

  const sectionPage = async (c: C, id: string, v?: Record<string, string>, problem?: string) => {
    const s = await findSection(sql, { id })
    if (!s) return web.notFound(c)
    return show(c, s.name, (
      <>
        <form method="post" class="stack">
          <SectionFields self={s.id} sections={await listSections(sql)}
            v={v ?? { name: s.name, description: s.description, parent: s.parentId ?? '', icon: s.icon, colour: s.colour }} />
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
    const v = (await web.form(c)).values(...sectionFields)
    const problem = await sectionProblem(v, id)
    if (problem) return sectionPage(c, id, v, problem)
    await sql`UPDATE sections SET slug = CASE WHEN extension IS NULL THEN ${slugify(v.name)} ELSE slug END, name = ${v.name}, description = ${v.description},
      parent_id = ${v.parent || null}, icon = ${v.icon}, colour = ${v.colour} WHERE id = ${id}`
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
      <h2>{t('Who is in them')}</h2>
      <ul>
        {joinable().map((g) => (
          <li>
            <a href={`/admin/groups/${g.id}`}>{groupName(g)}</a>
            {g.autoDays !== null && <span class="meta"> · {t('Members join by themselves after {days} days and {posts} posts', { days: g.autoDays, posts: g.autoPosts })}</span>}
          </li>
        ))}
      </ul>
      {!permissions.groups.some((g) => g.autoDays !== null) && (
        <form method="post" action="/admin/groups/levels">
          <p>{t('Members can also join a group by themselves once they have been here for a while. That way people you know can do more, and newcomers less.')}</p>
          <button class="button quiet">{t('Make two such groups to start with')}</button>
        </form>
      )}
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
  app.post('/admin/groups/levels', async (c) => {
    await sql.begin(async (tx) => {
      for (const { name, days, posts, clean } of usualLevels()) {
        if (permissions.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) continue
        await tx`INSERT INTO groups (name, position, auto_days, auto_posts, auto_clean, shown) VALUES (${name}, 10, ${days}, ${posts}, ${clean}, true)`
      }
    })
    await permissions.load(sql)
    await updateLevels(forum)
    return saved(c, '/admin/groups')
  })

  const autoFields = ['days', 'posts', 'clean'] as const
  const groupPage = async (c: C, id: string, v?: Record<string, string>, problem?: string) => {
    const g = permissions.groups.find((x) => x.id === id && !['guests', 'members'].includes(x.system ?? ''))
    if (!g) return web.notFound(c)
    const [count] = await sql<{ n: number; self: number }[]>`SELECT count(*)::int AS n, count(*) FILTER (WHERE by_itself)::int AS self FROM user_groups WHERE group_id = ${id}`
    const value = v ?? { name: g.name, shown: g.shown ? 'yes' : '', auto: g.autoDays !== null ? 'yes' : '', days: String(g.autoDays ?? 14), posts: String(g.autoPosts || 10), clean: String(g.autoDays === null ? 30 : g.autoClean) }
    return show(c, groupName(g), (
      <>
        <p>{tn('{n} member', '{n} members', count!.n)}{count!.self > 0 && ` · ${t('{n} of them joined by themselves', { n: count!.self })}`}</p>
        <form method="post" class="stack">
          {!g.system && <Field name="name" label={t('Name')} value={value.name} required maxlength={40} />}
          <Check name="shown" label={t('Show the name of the group beside what its members write')} checked={value.shown === 'yes'} />
          {!g.system && (
            <>
              <h2>{t('Joining by itself')}</h2>
              <Check name="auto" label={t('Members join this group by themselves')} checked={value.auto === 'yes'} />
              <Field name="days" label={t('Days since they joined the forum')} type="number" value={value.days} />
              <Field name="posts" label={t('Posts everyone can see')} type="number" value={value.posts} />
              <Field name="clean" label={t('Days without a warning')} type="number" value={value.clean} help={t('0 means that warnings don’t matter.')} />
              <p class="meta">{t('This is looked at every hour. Someone who no longer fits leaves the group again, such as after a warning. Members you add yourself stay.')}</p>
              <p class="meta">{t('What the group may do is set under Groups. To let only its members do something, choose No for Members and Yes for this group.')}</p>
            </>
          )}
          <button>{t('Save')}</button>
        </form>
        {!g.system && (
          <>
            <h2>{t('Remove')}</h2>
            <form method="post" action={`/admin/groups/${g.id}/remove`}>
              <p>{t('Its members stay on the forum, without what the group let them do.')}</p>
              <button class="button quiet">{t('Remove group')}</button>
            </form>
          </>
        )}
      </>
    ), problem)
  }
  app.get(`/admin/groups/:id${ID}`, (c) => groupPage(c, c.req.param('id')))
  app.post(`/admin/groups/:id${ID}`, async (c) => {
    const id = c.req.param('id')
    const g = permissions.groups.find((x) => x.id === id)
    if (!g) return web.notFound(c)
    const v = (await web.form(c)).values('name', 'shown', 'auto', ...autoFields)
    if (g.system) await sql`UPDATE groups SET shown = ${v.shown === 'yes'} WHERE id = ${id}`
    else {
      const numbers = autoFields.map((k) => (/^\d{1,5}$/.test(v[k]) ? Number(v[k]) : NaN)) as [number, number, number]
      const [days, posts, clean] = numbers
      if (!v.name || v.name.length > 40) return groupPage(c, id, v, t('Give the group a name of at most 40 characters.'))
      if (permissions.groups.some((x) => x.id !== id && x.name.toLowerCase() === v.name.toLowerCase())) return groupPage(c, id, v, t('There is already a group with that name.'))
      const auto = v.auto === 'yes'
      if (auto && numbers.some(Number.isNaN)) return groupPage(c, id, v, t('Use whole numbers, from 0 to 99999.'))
      await sql`UPDATE groups SET name = ${v.name}, shown = ${v.shown === 'yes'}, auto_days = ${auto ? days : null}, auto_posts = ${auto ? posts : 0}, auto_clean = ${auto ? clean : 0} WHERE id = ${id}`
      // Those who joined by themselves leave when that is turned off.
      if (!auto) await sql`DELETE FROM user_groups WHERE group_id = ${id} AND by_itself`
    }
    await permissions.load(sql)
    await updateLevels(forum)
    return saved(c, `/admin/groups/${id}`)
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
  const groupNames = (row: Row, groups: Group[]) => groups.filter((g) => row.groups.includes(g.id)).map(groupName).join(', ')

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
        <form method="post" action={`/admin/members/${m.id}/identity`} class="stack">
          <Field name="username" label={t('Username')} value={m.username} required maxlength={30} autocomplete="off" />
          <Field name="email" label={t('Email')} type="email" value={m.email} required maxlength={254} autocomplete="off" />
          <button>{t('Save')}</button>
        </form>
        <h2>{t('Groups')}</h2>
        <form method="post" class="stack">
          {joinable().map((g) => <Check name={`group-${g.id}`} label={groupName(g)} checked={m.groups.includes(g.id)} />)}
          <button>{t('Save groups')}</button>
        </form>
        {(await needsSecond(sql, m.id)) && (
          <>
            <h2>{t('Two-step sign-in')}</h2>
            <form method="post" action={`/admin/members/${m.id}/two-step`} class="stack">
              <p>{t('It is on. Turn it off only when the member has lost their phone, and you are sure it is really them who asks.')}</p>
              <button>{t('Turn it off')}</button>
            </form>
          </>
        )}
        <h2>{t('Delete this account')}</h2>
        <form method="post" action={`/admin/members/${m.id}/remove`} class="stack">
          <p>{t('For when a member asks for it. Someone who breaks the rules can be suspended instead, from their profile. A deleted account can’t be brought back.')}</p>
          <Check name="posts" label={t('Also delete everything they wrote')} checked={false} />
          <Check name="sure" label={t('Delete {username}', { username: m.username })} checked={false} />
          <button>{t('Delete account')}</button>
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
      await tx`DELETE FROM user_groups WHERE user_id = ${id} AND NOT (group_id = ANY (${wanted}::bigint[])) AND group_id IN (SELECT id FROM groups WHERE space_id IS NULL)`
      for (const g of wanted) await tx`INSERT INTO user_groups (user_id, group_id) VALUES (${id}, ${g}) ON CONFLICT DO NOTHING`
      return true
    })
    return ok ? saved(c, `/admin/members/${id}`) : memberPage(c, id, t('The forum needs at least one admin.'))
  })

  app.post(`/admin/members/:id${ID}/identity`, async (c) => {
    const account = await findAccount(sql, { id: c.req.param('id') })
    if (!account) return web.notFound(c)
    const { username, email } = (await web.form(c)).values('username', 'email')
    const actorId = c.var.who.user!.id
    if (username !== account.username) {
      if (!validUsername(username)) return memberPage(c, account.id, t('A username is 2 to 30 letters, numbers, - or _.'))
      if (!(await changeUsername(sql, actorId, account, username))) return memberPage(c, account.id, t('That username is taken.'))
    }
    if (email !== account.email) {
      if (!validEmail(email)) return memberPage(c, account.id, t('That email address doesn’t look right.'))
      if (!(await changeEmail(sql, account.id, email))) return memberPage(c, account.id, t('Another member uses that email address.'))
      await log(sql, { actorId, action: 'email-change', subject: username, userId: account.id })
      await inLanguage(account.language, () => tellChange(forum, account.email, t('An admin changed the email address of your account.'), '/account'))
    }
    return saved(c, `/admin/members/${account.id}`)
  })

  app.post(`/admin/members/:id${ID}/two-step`, async (c) => {
    const account = await findAccount(sql, { id: c.req.param('id') })
    if (!account) return web.notFound(c)
    await removeWay(sql, account.id, 'all')
    await log(sql, { actorId: c.var.who.user!.id, action: 'two-step-off', subject: account.username, userId: account.id })
    if (mailReady(forum.settings.all)) await inLanguage(account.language, () => forum.mail({
      to: account.email, subject: t('The protection of your account at {name} changed', { name: forum.settings.all.name }),
      text: t('An admin turned off two-step sign-in for you. Turn it on again here: {url}', { url: `${forum.config.origin}/account/two-step` }),
    }))
    return saved(c, `/admin/members/${account.id}`)
  })

  app.post(`/admin/members/:id${ID}/remove`, async (c) => {
    const id = c.req.param('id')
    const member = await findAccount(sql, { id })
    if (!member) return web.notFound(c)
    const f = await web.form(c)
    if (!f.has('sure')) return memberPage(c, id, t('Tick the box to confirm.'))
    if (!(await deleteMember(forum, member, { posts: f.has('posts'), actorId: c.var.who.user!.id === id ? undefined : c.var.who.user!.id }))) return memberPage(c, id, t('The forum needs at least one admin.'))
    return saved(c, '/admin/members')
  })

  // Moderation

  const moderationPage = (c: C, v?: Record<string, string>, problem?: string) => {
    const s = forum.settings.all
    const number = (name: 'approveFirst' | 'newcomerLinks' | 'newcomerPerHour', label: string, help?: string) => (
      <Field name={name} label={label} type="number" required value={v?.[name] ?? s[name]} help={help} />
    )
    return show(c, t('Moderation'), (
      <form method="post" class="stack">
        {number('approveFirst', t('Posts to approve from each new member'), t('The first ones wait until a moderator has looked at them. 0 turns this off.'))}
        {number('newcomerPerHour', t('Posts an hour for newcomers'), t('Someone is a newcomer until {n} of their posts are shown.', { n: NEWCOMER_POSTS }))}
        {number('newcomerLinks', t('Links in a newcomer’s post'), t('A post with more links than this waits for a moderator.'))}
        <Field name="heldWords" label={t('Words that make a post wait, one per line')} rows={5} value={v?.heldWords ?? s.heldWords.join('\n')} help={t('Also matches inside longer words.')} />
        <p class="meta">{t('None of this applies to moderators. Who moderates is set under Groups, or for one section under Sections.')}</p>
        <h2>{t('Signing up')}</h2>
        <Field name="questions" label={t('Questions when someone signs up with email, one per line')} rows={4} value={v?.questions ?? formatQuestions(s.signUpQuestions)} placeholder={t('What colour is the sky on a clear day? | blue')}
          help={t('Write the question, a | and the answer. More answers can follow, each after a |. One of the questions is asked. Choose something your members know and a program doesn’t.')} />
        <Field name="blockedDomains" label={t('Email domains that can’t sign up, one per line')} rows={3} value={v?.blockedDomains ?? s.blockedDomains.join('\n')} placeholder="example.com" />
        <Check name="checkSpammers" label={t('Refuse known spammers')} checked={v ? v.checkSpammers === 'yes' : s.checkSpammers} />
        <p class="meta">{t('Asks stopforumspam.org about everyone who signs up. It gets their network address and a hash of their email address, so say so in your privacy policy.')}</p>
        <Check name="renames" label={t('Members can change their username')} checked={v ? v.renames === 'yes' : s.renames} />
        <button>{t('Save')}</button>
      </form>
    ), problem)
  }
  app.get('/admin/moderation', (c) => moderationPage(c))
  app.post('/admin/moderation', async (c) => {
    const f = await web.form(c)
    const v = { ...f.values('approveFirst', 'newcomerPerHour', 'newcomerLinks', 'heldWords', 'questions', 'blockedDomains'), checkSpammers: f.has('checkSpammers') ? 'yes' : 'no', renames: f.has('renames') ? 'yes' : 'no' }
    const [approveFirst, newcomerPerHour, newcomerLinks] = [v.approveFirst, v.newcomerPerHour, v.newcomerLinks].map((n) => (/^\d{1,4}$/.test(n) ? Number(n) : NaN)) as [number, number, number]
    if ([approveFirst, newcomerPerHour, newcomerLinks].some(Number.isNaN)) return moderationPage(c, v, t('Use whole numbers, from 0 to 9999.'))
    if (newcomerPerHour < 1) return moderationPage(c, v, t('Newcomers must be able to write at least one post an hour.'))
    const heldWords = [...new Set(v.heldWords.split('\n').map((w) => w.trim()).filter(Boolean))].slice(0, 1000)
    const read = parseQuestions(v.questions)
    if ('error' in read) return moderationPage(c, v, t('This line needs a question, a | and an answer: {line}', { line: read.error }))
    const blockedDomains = [...new Set(v.blockedDomains.toLowerCase().split(/[\s,]+/).map((x) => x.replace(/^@|^\*\./, '')).filter(Boolean))].slice(0, 5000)
    await forum.settings.save(sql, {
      approveFirst, newcomerPerHour, newcomerLinks, heldWords, signUpQuestions: read.questions.slice(0, 100), blockedDomains, checkSpammers: f.has('checkSpammers'), renames: f.has('renames'),
    })
    return saved(c, '/admin/moderation')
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
        <h2>{t('Two-step sign-in')}</h2>
        <p>{t('Every member can turn it on for themselves under Account.')}</p>
        <Check name="staffTwoStep" label={t('Moderators and admins must use it')} checked={v ? v.staffTwoStep === 'yes' : s.staffTwoStep} />
        <p class="meta">{t('They can’t do anything else until they have set it up. It doesn’t apply to those who only sign in with the outside service.')}</p>
        <button>{t('Save')}</button>
      </form>
    ), problem)
  }
  app.get('/admin/sign-in', (c) => signInPage(c))
  app.post('/admin/sign-in', async (c) => {
    const f = await web.form(c)
    const v = f.values('signUp', 'oidcIssuer', 'oidcClientId', 'oidcLabel', 'oidcOnly', 'staffTwoStep')
    const issuer = v.oidcIssuer && URL.canParse(v.oidcIssuer) ? new URL(v.oidcIssuer) : null
    const local = issuer?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(issuer.hostname)
    if (v.oidcIssuer && issuer?.protocol !== 'https:' && !local) return signInPage(c, v, t('The address of the service must start with https://.'))
    if (v.oidcIssuer && v.oidcIssuer !== forum.settings.all.oidcIssuer) {
      const found = await findIssuer(v.oidcIssuer)
      if (!found) return signInPage(c, v, t('No account service answers at that address. Look for “issuer” in its settings or guide.'))
      v.oidcIssuer = found
    }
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
      oidcOnly: v.oidcOnly === 'yes', staffTwoStep: v.staffTwoStep === 'yes', ...(secret ? { oidcClientSecret: secret } : {}),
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
          <MailFields s={s} v={v} />
          <button>{t('Save')}</button>
        </form>
        {mailReady(s) && (
          <form method="post" action="/admin/mail/test">
            <h2>{t('Try it')}</h2>
            <button class="button">{t('Send a test to {email}', { email: c.var.who.user!.email })}</button>
          </form>
        )}
        <h2>{t('Replying by email')}</h2>
        <p>{t('Members can answer notifications from their mail program when the forum can read a mailbox. Use one of its own, because everything in it is deleted after reading.')} {mailInReady(s) && <strong>{t('It is on.')}</strong>}</p>
        <form method="post" action="/admin/mail/in" class="stack">
          <MailInFields s={s} v={v} />
          <button>{t('Save')}</button>
        </form>
      </>
    ), problem)
  }
  app.get('/admin/mail', (c) => mailPage(c))
  app.post('/admin/mail', async (c) => {
    const f = await web.form(c)
    const problem = await saveMail(forum, f)
    return problem ? mailPage(c, f.values('smtpHost', 'smtpPort', 'smtpUser', 'mailFrom'), problem) : saved(c, '/admin/mail')
  })
  app.post('/admin/mail/in', async (c) => {
    const f = await web.form(c)
    const problem = await saveMailIn(forum, f)
    return problem ? mailPage(c, f.values(...MAIL_IN), problem) : saved(c, '/admin/mail')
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

  const State = ({ x }: { x: { enabled: boolean; running: boolean } }) => (
    <span class="tag">{x.running ? t('On') : x.enabled ? t('Not running') : t('Off')}</span>
  )
  const extensionsPage = async (c: C, problem?: string) => {
    const list = await forum.ext.list()
    return show(c, t('Extensions'), (
      <>
        {forum.config.safeMode && <Notice text={t('Phurmur runs in safe mode, so all extensions are off.')} />}
        <MarketLink c={c} kind="extension" forum={forum} list={list.map((x) => ({ ...x, name: x.manifest.name }))} />
        <ul class="list">
          {list.map((x) => (
            <li>
              <div>
                <h2><a href={`/admin/extensions/${x.manifest.id}`}>{x.manifest.name}</a> <State x={x} /></h2>
                <p>{x.manifest.description}</p>
                {x.error && <Problem text={x.error} />}
                <FromMarket kind="extension" id={x.manifest.id} x={x} />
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
    const sections = m.settings.some((f) => f.type === 'sections') ? await listSections(sql) : []
    const log = await sql<{ at: Date; message: string }[]>`
      SELECT at, message FROM log WHERE source = ${`extension ${id}`} ORDER BY id DESC LIMIT 20`
    return show(c, m.name, (
      <>
        <p>{m.description}</p>
        <p class="meta">{m.version} <State x={x} /></p>
        <Problem text={x.error} />
        <FromMarket kind="extension" id={id} x={x} />
        <h2>{t('What it may do')}</h2>
        <ul>
          <li>{t('Read the forum and change how pages look')}</li>
          {m.capabilities.map((k) => <li>{t(capabilities[k])}{k === 'http' && `: ${m.hosts.join(', ')}`}</li>)}
        </ul>
        <div class="row">
          {(!x.enabled || !x.running) && (
            <form method="post" action={`/admin/extensions/${id}/on`}><button class="button">{t('Allow this and turn on')}</button></form>
          )}
          {x.running && forum.ext.links('admin', c.var.who.can).filter((l) => l.extension === id).map((l) => <a class="button" href={l.href}>{l.label}</a>)}
          {x.enabled && <form method="post" action={`/admin/extensions/${id}/off`}><button class="button quiet">{t('Turn off')}</button></form>}
        </div>
        {m.settings.length > 0 && (
          <>
            <h2>{t('Settings')}</h2>
            <form method="post" action={`/admin/extensions/${id}/settings`} class="stack">
              {m.settings.map((f) => {
                const value = x.settings[f.key]
                if (f.type === 'checkbox') return <Check name={f.key} label={f.label} checked={value === true} />
                if (f.type === 'sections') {
                  return (
                    <fieldset>
                      <legend>{f.label}</legend>
                      {f.help && <p class="meta">{f.help}</p>}
                      {sections.map((s) => <label class="check"><input type="checkbox" name={`${f.key}.${s.id}`} checked={Array.isArray(value) && value.includes(s.id)} /> {s.name}</label>)}
                    </fieldset>
                  )
                }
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
            <ul class="log">{log.map((l) => <li><Time at={l.at} exact /> {l.message}</li>)}</ul>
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
        if (s.type === 'sections') {
          values[s.key] = forum.permissions.sections.filter((section) => f.has(`${s.key}.${section}`))
          continue
        }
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
