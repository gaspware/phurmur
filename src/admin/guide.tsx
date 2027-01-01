import { readLayout, areas } from '../blocks/layout.ts'
import { t } from '../core/i18n.ts'
import { mailReady } from '../core/mail.ts'
import { slugify } from '../forum/queries.ts'
import { choices, isColour, joinLooks, readLook } from '../themes/look.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Check, Field } from '../web/parts.tsx'
import { MailFields, saveMail } from './mail.tsx'
import { createShell } from './shell.tsx'

const steps = ['look', 'start', 'mail', 'people'] as const
type Step = (typeof steps)[number]

type NewSection = { name: string; description: string; icon: string; onlyAdmins?: boolean }
const sectionSets = (): Record<string, { label: string; help: string; sections: NewSection[] }> => ({
  product: { label: t('A product or project'), help: t('News, Help, Ideas, Show and tell'), sections: [
    { name: t('News'), icon: '📣', description: t('What is new. Only admins start topics here.'), onlyAdmins: true },
    { name: t('Help'), icon: '🙋', description: t('Ask, and help others.') },
    { name: t('Ideas'), icon: '💡', description: t('What would you like to see?') },
    { name: t('Show and tell'), icon: '✨', description: t('What have you made?') },
  ] },
  club: { label: t('A club or group'), help: t('News, Events, Talk, Buy and sell'), sections: [
    { name: t('News'), icon: '📣', description: t('What is new. Only admins start topics here.'), onlyAdmins: true },
    { name: t('Events'), icon: '📅', description: t('When and where we meet.') },
    { name: t('Talk'), icon: '💬', description: t('Everything else.') },
    { name: t('Buy and sell'), icon: '🏷️', description: t('Things looking for a new home.') },
  ] },
  one: { label: t('Just one section'), help: t('General. Add more when you need them.'), sections: [] },
})
/** Null keeps the theme's own front page. */
const frontPages = (): Record<string, { label: string; help: string; layout: unknown }> => ({
  welcome: { label: t('Welcome'), help: t('A greeting for visitors, the sections, and what happens beside them'), layout: null },
  latest: { label: t('Latest first'), help: t('The newest topics on top, and the sections below'), layout: {
    above: [{ type: 'banner', show: 'guests' }],
    main: [{ type: 'latest-topics', data: { limit: 10 } }, { type: 'sections' }],
    side: [{ type: 'invitation' }, { type: 'statistics' }, { type: 'online' }],
  } },
  simple: { label: t('Simple'), help: t('Only the sections'), layout: { main: [{ type: 'sections' }] } },
})

/** A few questions after the first admin account is made. Each can be skipped and changed later. */
export function guideRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql, themes, blocks, permissions } = forum
  const { show } = createShell(web)

  const titles = (): Record<Step, string> => ({ look: t('Look'), start: t('Front page and sections'), mail: t('Email'), people: t('Who can join') })
  const stepOf = (c: C) => steps.find((s) => s === c.req.param('step'))
  const after = (step: Step) => (steps[steps.indexOf(step) + 1] ? `/admin/guide/${steps[steps.indexOf(step) + 1]}` : '/admin/guide/done')
  /** The one section from the start, if nobody has used or changed it. */
  const untouched = async () => {
    const rows = await sql<{ id: string; slug: string; used: boolean }[]>`SELECT id, slug, EXISTS (SELECT 1 FROM topics WHERE section_id = sections.id) AS used FROM sections`
    return rows.length === 1 && rows[0]!.slug === 'general' && !rows[0]!.used ? rows[0]!.id : null
  }

  const Choice = ({ name, label, options, chosen }: { name: string; label: string; options: Record<string, { label: string; help?: string }>; chosen: string }) => (
    <fieldset class="choices">
      <legend>{label}</legend>
      {Object.entries(options).map(([value, o]) => (
        <label><input type="radio" name={name} value={value} checked={value === chosen} /> <span>{o.label}{o.help && <span class="meta">{o.help}</span>}</span></label>
      ))}
    </fieldset>
  )

  const page = async (c: C, step: Step, problem?: string, v?: Record<string, string>) => {
    const s = forum.settings.all
    const { look } = themes
    const fields = {
      look: () => (
        <>
          <Field name="accent" label={t('Accent colour')} type="color" value={look.accent} help={t('Used for buttons and, if you like, the header.')} />
          <Choice name="header" label={t('Header')} chosen={look.header} options={{ accent: { label: t('Accent colour') }, panel: { label: t('Like the page') } }} />
          <Choice name="mode" label={t('Light or dark')} chosen={look.mode} options={{ auto: { label: t('What the visitor’s device uses') }, light: { label: t('Always light') }, dark: { label: t('Always dark') } }} />
        </>
      ),
      start: async () => (
        <>
          <Choice name="front" label={t('Front page')} chosen="welcome" options={frontPages()} />
          <Choice name="list" label={t('Lists of sections')} chosen={look.sections} options={{
            list: { label: t('Classic list'), help: t('One row each, with the latest topic beside it') },
            cards: { label: t('Cards'), help: t('Boxes side by side') },
            compact: { label: t('Compact'), help: t('Short rows, for many sections') },
            grouped: { label: t('Grouped under headings'), help: t('Main sections become headings over those inside them') },
          }} />
          {(await untouched()) && <Choice name="sections" label={t('What is the forum for?')} chosen="product" options={sectionSets()} />}
        </>
      ),
      mail: () => (
        <>
          <p>{t('The forum needs a mail server to let people sign up, reset a password and get notifications. Your mail provider has these details.')}</p>
          <MailFields s={s} v={v} />
        </>
      ),
      people: () => (
        <>
          <Check name="signUp" label={t('People can create an account with their email address')} checked={s.signUp || mailReady(s)} />
          {!mailReady(s) && <p class="meta">{t('Starts working once sending email is set up.')}</p>}
          <p class="meta">{t('The first post of each new member waits until a moderator has looked at it. Change that under Moderation.')}</p>
        </>
      ),
    }
    return show(c, titles()[step], (
      <>
        <p class="meta">{t('Step {n} of {total}', { n: steps.indexOf(step) + 1, total: steps.length })}</p>
        <form method="post" class="stack">
          {await fields[step]()}
          <div class="row">
            <button>{t('Save and go on')}</button>
            <a href={after(step)}>{t('Skip')}</a>
          </div>
        </form>
      </>
    ), problem)
  }
  app.get('/admin/guide', (c) => c.redirect(`/admin/guide/${steps[0]}`))
  app.get('/admin/guide/done', async (c) => {
    await forum.settings.save(sql, { guideDone: true })
    return show(c, t('Your forum is ready'), (
      <>
        <p><a class="button" href="/">{t('Go to the forum')}</a></p>
        <h2>{t('Good to do next')}</h2>
        <ul>
          <li><a href="/admin/layout">{t('Move the blocks around, or add your own')}</a></li>
          <li><a href="/admin/sections">{t('Change the sections')}</a></li>
          <li><a href="/admin/extensions">{t('Turn on reactions, polls or marked answers')}</a></li>
          <li><a href="/admin/pages">{t('Write your rules, and a page about privacy')}</a></li>
          <li><a href="/admin/system">{t('Download a backup once in a while')}</a></li>
          {!mailReady(forum.settings.all) && <li><a href="/admin/mail">{t('Set up sending email')}</a></li>}
        </ul>
      </>
    ))
  })
  app.get('/admin/guide/:step', (c) => {
    const step = stepOf(c)
    return step ? page(c, step) : web.notFound(c)
  })
  app.post('/admin/guide/:step', async (c) => {
    const step = stepOf(c)
    if (!step) return web.notFound(c)
    const f = await web.form(c)
    if (step === 'look') {
      const v = f.values('accent', 'header', 'mode')
      if (!isColour(v.accent) || !(choices.header as readonly string[]).includes(v.header) || !(choices.mode as readonly string[]).includes(v.mode)) return page(c, step, t('Choose a colour and the other options.'))
      await themes.saveLook(joinLooks(themes.look, readLook(v)), themes.css)
    } else if (step === 'start') {
      const front = frontPages()
      const choice = f.get('front')
      if (!Object.hasOwn(front, choice)) return page(c, step, t('Choose a front page.'))
      const { layout } = front[choice]!
      if (layout) await themes.saveLayout('home', blocks.clean(readLayout(layout, areas.home)))
      else await themes.resetLayout('home')
      await themes.saveLook(joinLooks(themes.look, readLook({ sections: f.get('list') })), themes.css)
      const sets = sectionSets()
      const general = await untouched()
      const set = Object.hasOwn(sets, f.get('sections')) ? sets[f.get('sections')]! : null
      if (general && set?.sections.length) {
        await sql.begin(async (tx) => {
          await tx`DELETE FROM sections WHERE id = ${general}`
          for (const [position, x] of set.sections.entries()) {
            const [made] = await tx<{ id: string }[]>`INSERT INTO sections (slug, name, description, icon, position)
              VALUES (${slugify(x.name)}, ${x.name}, ${x.description}, ${x.icon}, ${position}) RETURNING id`
            if (x.onlyAdmins) await tx`INSERT INTO permissions (group_id, section_id, permission, allowed)
              SELECT id, ${made!.id}, 'topic.create', false FROM groups WHERE system <> 'admins'`
          }
        })
        await permissions.load(sql)
      }
    } else if (step === 'mail') {
      const problem = await saveMail(forum, f)
      if (problem) return page(c, step, problem, f.values('smtpHost', 'smtpPort', 'smtpUser', 'mailFrom'))
    } else await forum.settings.save(sql, { signUp: f.has('signUp') })
    return c.redirect(after(step), 303)
  })
}
