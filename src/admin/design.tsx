import { raw } from 'hono/html'
import { areaNames, areas, ownAreas, pageNames, readLayout, type Layout, type PageKind } from '../blocks/layout.ts'
import { isLanguage, languageNames, t } from '../core/i18n.ts'
import { formatLinks, parseLinks } from '../core/settings.ts'
import { forumPath } from '../forum/front.tsx'
import { findPage, listPages, type OwnPage } from '../forum/pages.ts'
import { findTopics, listSections, slugify, topicPath } from '../forum/queries.ts'
import { choices, colourNames, fontId, fonts, hardToRead, isColour, joinLooks, readLook, type Look } from '../themes/look.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Check, Field } from '../web/parts.tsx'
import { version } from '../web/version.ts'
import { editorTexts } from './texts.ts'
import { FromMarket, MarketLink } from './marketplace.tsx'
import { createShell, errorText } from './shell.tsx'

const MAX_CSS = 100_000

/** The admin pages for how the forum looks: name, look, layout, own pages, images and themes. */
export function designRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql, themes, images, blocks } = forum
  const { show, saved } = createShell(web)

  const Select = ({ name, label, value, options, help }: { name: string; label: string; value: string; options: [string, string][]; help?: string }) => (
    <>
      <label for={name}>{label}</label>
      <select id={name} name={name} aria-describedby={help ? `${name}-help` : undefined}>
        {options.map(([v, text]) => <option value={v} selected={v === value}>{text}</option>)}
      </select>
      {help && <p id={`${name}-help`} class="meta">{help}</p>}
    </>
  )
  /** Data for a script. It isn't run, so the Content-Security-Policy allows it. */
  const Data = ({ value }: { value: unknown }) => (
    <script type="application/json" id="data">{raw(JSON.stringify(value).replaceAll('<', '\\u003c'))}</script>
  )

  /** What public/links.js says, for one list of links. */
  const linkTexts = (name: string) => JSON.stringify({
    name, label: t('Text'), url: t('Address'), add: t('Add link'), up: t('Move up'), down: t('Move down'), remove: t('Remove'),
  })

  // The forum itself

  const forumPage = async (c: C, v?: Record<string, string>, problem?: string) => {
    const s = forum.settings.all
    const all = await images.list()
    return show(c, t('Forum'), (
      <form method="post" class="stack">
        <Field name="name" label={t('Forum name')} value={v?.name ?? s.name} required maxlength={60} />
        <Select name="language" label={t('Language')} value={v?.language ?? s.language} options={languageNames()}
          help={t('What visitors see. Members can choose another one for themselves.')} />
        <Select name="logo" label={t('Logo')} value={v?.logo ?? s.logo} options={[['', t('None')], ...all.map((i): [string, string] => [i.file, i.name])]}
          help={t('Upload it under Images first.')} />
        <Select name="icon" label={t('Icon')} value={v?.icon ?? s.icon} options={[['', t('The one of Phurmur')], ...all.map((i): [string, string] => [i.file, i.name])]}
          help={t('Shown in tabs, in notifications and on home screens. A square PNG of 512 pixels works everywhere.')} />
        <div data-links={linkTexts(t('Header links'))}><Field name="headerLinks" label={t('Header links, one per line')} rows={4} value={v?.headerLinks ?? formatLinks(s.headerLinks)} placeholder="Website | https://example.com" /></div>
        <div data-links={linkTexts(t('Footer links'))}><Field name="footerLinks" label={t('Footer links, one per line')} rows={4} value={v?.footerLinks ?? formatLinks(s.footerLinks)} placeholder="Privacy | https://example.com/privacy" /></div>
        <button>{t('Save')}</button>
        <script type="module" src={`/links.js?v=${version}`}></script>
      </form>
    ), problem)
  }
  app.get('/admin', (c) => forumPage(c))
  app.post('/admin', async (c) => {
    const v = (await web.form(c)).values('name', 'language', 'logo', 'icon', 'headerLinks', 'footerLinks')
    const header = parseLinks(v.headerLinks)
    const footer = parseLinks(v.footerLinks)
    if (!v.name || v.name.length > 60) return forumPage(c, v, t('Give the forum a name of at most 60 characters.'))
    const known = await images.list()
    if ([v.logo, v.icon].some((x) => x && !known.some((i) => i.file === x))) return forumPage(c, v, t('That image is gone. Choose another one.'))
    if ('error' in header) return forumPage(c, v, t('This header link doesn’t look right: {line}', { line: header.error }))
    if ('error' in footer) return forumPage(c, v, t('This footer link doesn’t look right: {line}', { line: footer.error }))
    await forum.settings.save(sql, { name: v.name, ...(isLanguage(v.language) ? { language: v.language } : {}), logo: v.logo, icon: v.icon, headerLinks: header.links, footerLinks: footer.links })
    return saved(c, '/admin')
  })

  // Look

  const readLookForm = async (c: C) => {
    const f = await web.form(c)
    const side = (mode: 'light' | 'dark') => Object.fromEntries(colourNames.map((n) => [n, f.get(`${mode}.${n}`)]))
    const names = [...Object.keys(choices), 'accent', 'text', 'heading']
    const input = { ...Object.fromEntries(names.map((n) => [n, f.get(n)])), light: side('light'), dark: side('dark') }
    return { look: joinLooks(themes.look, readLook(input)), css: f.get('css') }
  }
  const lookPage = async (c: C, look: Look = themes.look, css = themes.css, problem?: string) => {
    const label = {
      mode: t('Light or dark'), header: t('Header'), size: t('Text size'), corners: t('Corners'), spacing: t('Spacing'), width: t('Page width'),
      sections: t('Lists of sections'), topics: t('Lists of topics'),
    }
    const option: Record<string, string> = {
      auto: t('What the visitor’s device uses'), light: t('Always light'), dark: t('Always dark'), accent: t('Accent colour'), panel: t('Like the page'),
      small: t('Small'), normal: t('Normal'), large: t('Large'), none: t('None'), medium: t('Medium'), compact: t('Compact'), roomy: t('Roomy'), narrow: t('Narrow'), wide: t('Wide'),
      list: t('Classic list'), cards: t('Cards'), grouped: t('Grouped under headings'),
    }
    const colour = {
      background: t('Background'), panel: t('Boxes'), text: t('Text'), quiet: t('Quiet text'), line: t('Lines'), link: t('Links'),
    }
    const fontNames: Record<string, string> = {
      system: t('System'), humanist: t('Humanist'), geometric: t('Geometric'), rounded: t('Rounded'), serif: t('Serif'), oldstyle: t('Old style'), mono: t('Monospace'),
    }
    const fontOptions = [...themes.fonts.map((f): [string, string] => [fontId(f), f.name]), ...Object.keys(fonts).map((k): [string, string] => [k, fontNames[k]!])]
    const Choice = ({ name }: { name: keyof typeof choices }) => (
      <Select name={name} label={label[name]} value={look[name]} options={choices[name].map((v) => [v, option[v]!])} />
    )
    const warnings = hardToRead(look)
    return show(c, t('Look'), (
      <div class="editor">
        <div>
          <p id="contrast" class="problem" hidden={!warnings.length}>{warnings.join(' ')}</p>
          <form method="post" class="stack" id="look">
            <Field name="accent" label={t('Accent colour')} type="color" value={look.accent} />
            <Choice name="header" />
            <Choice name="sections" /><Choice name="topics" />
            <Choice name="mode" />
            {(['light', 'dark'] as const).map((mode) => (
              <fieldset>
                <legend>{mode === 'light' ? t('Light mode') : t('Dark mode')}</legend>
                <div class="swatches">
                  {colourNames.map((n) => <label><input type="color" name={`${mode}.${n}`} value={look[mode][n]} /> {colour[n]}</label>)}
                </div>
              </fieldset>
            ))}
            <Select name="text" label={t('Font')} value={look.text} options={fontOptions} help={t('These are already on people’s devices, so they differ a little between them.')} />
            <Select name="heading" label={t('Font for headings')} value={look.heading} options={fontOptions} />
            <Choice name="size" /><Choice name="corners" /><Choice name="spacing" /><Choice name="width" />
            <Field name="css" label={t('Your own CSS')} rows={6} value={css} maxlength={MAX_CSS} help={t('For the last details. The admin pages don’t use it, so you can always undo a mistake.')} />
            <button>{t('Save')}</button>
          </form>
          <form method="post" action="/admin/look/reset"><button class="button quiet">{t('Go back to the theme’s own look')}</button></form>
        </div>
        <Preview />
        <Data value={{ url: '/', pages: await previewPages(c), texts: editorTexts() }} />
        <script type="module" src={`/look-editor.js?v=${version}`}></script>
      </div>
    ), problem)
  }
  const Preview = () => (
    <div class="preview">
      <div class="row" id="preview-tools"></div>
      <noscript><p>{t('The preview needs JavaScript.')}</p></noscript>
      <div class="frame"><iframe id="preview" title={t('Preview')}></iframe></div>
    </div>
  )
  app.get('/admin/look', (c) => lookPage(c))
  app.post('/admin/look', async (c) => {
    const { look, css } = await readLookForm(c)
    if (css.length > MAX_CSS) return lookPage(c, look, css, t('The CSS is too long.'))
    if (!isColour(look.accent)) return lookPage(c)
    await themes.saveLook(look, css)
    themes.drafts.delete(c.var.who.user!.id)
    return saved(c, '/admin/look')
  })
  app.post('/admin/look/reset', async (c) => {
    await themes.resetLook()
    return saved(c, '/admin/look')
  })

  // Previews. Unsaved changes stay in memory, for the admin who makes them.

  app.post('/admin/look/draft', async (c) => {
    const draft = await readLookForm(c)
    themes.drafts.set(c.var.who.user!.id, { ...draft, layouts: {} })
    return c.json({ warnings: hardToRead(draft.look) })
  })
  app.get('/admin/preview.css', (c) => {
    const draft = themes.drafts.get(c.var.who.user!.id)
    return c.body(themes.sheet(draft?.look, draft?.css), 200, { 'Content-Type': 'text/css; charset=utf-8' })
  })

  // Layout

  type Target = { key: string; name: string; areas: readonly string[]; page?: OwnPage }
  const findTarget = async (key: string): Promise<Target | null> => {
    if (Object.hasOwn(areas, key)) return { key, name: pageNames()[key as PageKind], areas: areas[key as PageKind] }
    const other = forum.ext.layouts.get(key)
    if (other) return { key, name: other.name, areas: ownAreas }
    const id = /^page-([1-9]\d{0,17})$/.exec(key)?.[1]
    const page = id ? await findPage(sql, { id }) : null
    return page && { key, name: page.title, areas: ownAreas, page }
  }
  /** An address where the layout can be seen. */
  const exampleOf = async (c: C, key: string, page?: OwnPage): Promise<string | null> => {
    if (page) return `/p/${page.slug}`
    const other = forum.ext.layouts.get(key)
    if (other) return other.example()
    if (key === 'profile') return `/u/${encodeURIComponent(c.var.who.user!.username)}`
    if (key === 'topic') return findTopics(sql, { limit: 1 }).then(([x]) => (x ? topicPath(x) : null))
    if (key === 'section') return listSections(sql).then(([s]) => (s ? `/s/${s.slug}` : null))
    return forumPath(forum)
  }
  /** The kinds of pages to see a look on. */
  const previewPages = async (c: C) => {
    const pages = [[t('Front page'), '/'], [t('A section'), await exampleOf(c, 'section')], [t('A topic'), await exampleOf(c, 'topic')]] as const
    return pages.filter(([, url]) => url).map(([label, url]) => ({ label, url }))
  }
  const parseLayout = (text: string, target: Target): Layout => {
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      throw new Error(t('The layout is not valid.'))
    }
    return blocks.clean(readLayout(input, target.areas))
  }

  app.get('/admin/layout/:key?', async (c) => {
    const target = await findTarget(c.req.param('key') ?? 'home')
    if (!target) return web.notFound(c)
    const { key, page } = target
    const layout = page?.layout ?? themes.layout(key)
    const names = areaNames()
    const tabs = [...Object.entries(pageNames()), ...[...forum.ext.layouts].map(([k, x]) => [k, `${x.from}: ${x.name}`] as const), ...(await listPages(sql)).map((p) => [`page-${p.id}`, p.title] as const)]
    return show(c, t('Layout'), (
      <>
        <nav class="tabs" aria-label={t('Page')}>
          {tabs.map(([k, name]) => <a href={`/admin/layout/${k}`} aria-current={k === key ? 'page' : undefined}>{name}</a>)}
        </nav>
        <div class="editor">
          <div id="layout"><noscript><p>{t('The layout editor needs JavaScript. The rest of the forum doesn’t.')}</p></noscript></div>
          <Preview />
        </div>
        {!page && (
          <form method="post" action={`/admin/layout/${key}/reset`} id="reset" hidden={!themes.isChanged(key)}>
            <button class="button quiet">{t('Go back to the theme’s own layout')}</button>
          </form>
        )}
        <Data value={{
          save: `/admin/layout/${key}`, url: await exampleOf(c, key, page),
          areas: target.areas.map((id) => ({ id, name: names[id] })), layout: blocks.clean(readLayout(layout, target.areas)),
          types: blocks.describe(), images: await images.list(), sections: (await listSections(sql)).filter((s) => !s.extension).map(({ id, name }) => ({ id, name })), texts: editorTexts(),
        }} />
        <script type="module" src={`/layout-editor.js?v=${version}`}></script>
      </>
    ))
  })
  app.post('/admin/layout/:key', async (c) => {
    const target = await findTarget(c.req.param('key'))
    if (!target) return web.notFound(c)
    try {
      const layout = parseLayout((await web.form(c)).keep('layout'), target)
      if (target.page) await sql`UPDATE pages SET layout = ${sql.json(layout as any)} WHERE id = ${target.page.id}`
      else await themes.saveLayout(target.key, layout)
    } catch (err) {
      return c.json({ problem: errorText(err) }, 400)
    }
    return c.json({})
  })
  app.post('/admin/layout/:key/draft', async (c) => {
    const target = await findTarget(c.req.param('key'))
    if (!target) return web.notFound(c)
    try {
      const layout = parseLayout((await web.form(c)).keep('layout'), target)
      themes.drafts.set(c.var.who.user!.id, { layouts: { [target.key]: layout } })
    } catch (err) {
      return c.json({ problem: errorText(err) }, 400)
    }
    return c.json({})
  })
  app.post('/admin/layout/:key/reset', async (c) => {
    const key = c.req.param('key')
    if (!Object.hasOwn(areas, key) && !forum.ext.layouts.has(key)) return web.notFound(c)
    await themes.resetLayout(key)
    return saved(c, `/admin/layout/${key}`)
  })

  // The front page

  const frontPage = async (c: C, problem?: string) => {
    const now = forum.settings.all.frontPage
    const choices: { id: string; name: string; help?: string; from?: string; edit?: string }[] = [
      { id: '', name: t('The forum'), help: t('The blocks you choose under Layout, such as the sections and the newest topics.'), edit: '/admin/layout/home' },
      ...[...forum.ext.frontPages].map(([id, x]) => ({ id, name: x.name, help: x.description, from: x.from, edit: x.layout ? `/admin/layout/${x.layout}` : `/admin/extensions/${x.extension}` })),
      ...(await listPages(sql)).filter((p) => p.published).map((p) => ({ id: `page:${p.id}`, name: p.title, help: t('One of your own pages.'), edit: `/admin/layout/page-${p.id}` })),
    ]
    const gone = now !== '' && !choices.some((x) => x.id === now)
    return show(c, t('Front page'), (
      <>
        <p>{t('What people see first. With anything but the forum, the forum moves to /forum and gets a link at the top.')}</p>
        {gone && <p class="notice">{t('The one you chose isn’t here right now, so people see the forum. It comes back when its extension or page does.')}</p>}
        <form method="post" class="stack">
          {choices.map((x) => (
            <div class="panel front-choice">
              <label class="check"><input type="radio" name="front" value={x.id} required checked={x.id === now} /> <span><strong>{x.name}</strong>{x.from && <> <span class="tag">{x.from}</span></>}{x.help && <><br /><span class="meta">{x.help}</span></>}</span></label>
              <p class="row"><a href={x.id === now ? '/' : `/?front=${encodeURIComponent(x.id)}`}>{t('Look at it')}</a>{x.edit && <a href={x.edit}>{t('Change it')}</a>}</p>
            </div>
          ))}
          <button>{t('Save')}</button>
        </form>
        <p class="meta">{t('Extensions can add more, and you can make your own under Pages.')}</p>
      </>
    ), problem)
  }
  app.get('/admin/front', (c) => frontPage(c))
  app.post('/admin/front', async (c) => {
    const id = (await web.form(c)).get('front')
    const known = id === '' || forum.ext.frontPages.has(id) || (await listPages(sql)).some((p) => p.published && id === `page:${p.id}`)
    if (!known) return frontPage(c, t('That one isn’t here any more. Choose another.'))
    await forum.settings.save(sql, { frontPage: id })
    return saved(c, '/admin/front')
  })

  // Own pages

  const PageFields = ({ v }: { v: Partial<Record<'title' | 'slug', string>> & { showTitle: boolean; published: boolean } }) => (
    <>
      <Field name="title" label={t('Title')} value={v.title} required maxlength={100} />
      <Field name="slug" label={t('Address')} value={v.slug} maxlength={60} help={t('The last part of the address, such as “rules”. Leave empty to use the title.')} />
      <Check name="showTitle" label={t('Show the title above the blocks')} checked={v.showTitle} />
      <Check name="published" label={t('Everyone can see it')} checked={v.published} />
    </>
  )
  const readPage = async (c: C, self?: string) => {
    const f = await web.form(c)
    const v = { ...f.values('title', 'slug'), showTitle: f.has('showTitle'), published: f.has('published') }
    const slug = slugify(v.slug || v.title)
    const other = await findPage(sql, { slug })
    const problem = !v.title || v.title.length > 100 ? t('Give the page a title of at most 100 characters.')
      : !slug ? t('The address needs at least one letter a–z or a number.')
      : other && other.id !== self ? t('There is already a page with that address.')
      : undefined
    return { v, slug, problem }
  }
  const pagesPage = async (c: C, v: Parameters<typeof PageFields>[0]['v'] = { showTitle: true, published: false }, problem?: string) => show(c, t('Pages'), (
    <>
      <p>{t('For rules, an about page and the like. Add a link to a page under Forum.')}</p>
      <ul>
        {(await listPages(sql)).map((p) => (
          <li><a href={`/admin/pages/${p.id}`}>{p.title}</a> <span class="meta">/p/{p.slug}</span>{!p.published && <> <span class="tag">{t('Draft')}</span></>}</li>
        ))}
      </ul>
      <h2>{t('New page')}</h2>
      <form method="post" class="stack"><PageFields v={v} /><button>{t('Add page')}</button></form>
    </>
  ), problem)
  app.get('/admin/pages', (c) => pagesPage(c))
  app.post('/admin/pages', async (c) => {
    const { v, slug, problem } = await readPage(c)
    if (problem) return pagesPage(c, v, problem)
    const [row] = await sql<{ id: string }[]>`INSERT INTO pages (slug, title, show_title, published)
      VALUES (${slug}, ${v.title}, ${v.showTitle}, ${v.published}) RETURNING id`
    return c.redirect(`/admin/layout/page-${row!.id}`, 303)
  })
  const pagePage = async (c: C, id: string, v?: Parameters<typeof PageFields>[0]['v'], problem?: string) => {
    const page = await findPage(sql, { id })
    if (!page) return web.notFound(c)
    return show(c, page.title, (
      <>
        <p class="row"><a class="button" href={`/admin/layout/page-${id}`}>{t('Edit the blocks')}</a> <a href={`/p/${page.slug}`}>{t('Open the page')}</a></p>
        <form method="post" class="stack"><PageFields v={v ?? page} /><button>{t('Save')}</button></form>
        <h2>{t('Remove')}</h2>
        <form method="post" action={`/admin/pages/${id}/remove`} class="stack">
          <Check name="sure" label={t('Delete this page and its blocks')} checked={false} />
          <button class="quiet">{t('Delete page')}</button>
        </form>
      </>
    ), problem)
  }
  app.get(`/admin/pages/:id${ID}`, (c) => pagePage(c, c.req.param('id')))
  app.post(`/admin/pages/:id${ID}`, async (c) => {
    const id = c.req.param('id')
    const { v, slug, problem } = await readPage(c, id)
    if (problem) return pagePage(c, id, v, problem)
    await sql`UPDATE pages SET slug = ${slug}, title = ${v.title}, show_title = ${v.showTitle}, published = ${v.published} WHERE id = ${id}`
    return saved(c, `/admin/pages/${id}`)
  })
  app.post(`/admin/pages/:id${ID}/remove`, async (c) => {
    const id = c.req.param('id')
    if (!(await web.form(c)).has('sure')) return pagePage(c, id, undefined, t('Tick the box to delete the page.'))
    await sql`DELETE FROM pages WHERE id = ${id}`
    return saved(c, '/admin/pages')
  })

  // Images

  const FileForm = ({ action, label, accept, button }: { action: string; label: string; accept: string; button: string }) => (
    <form method="post" action={action} enctype="multipart/form-data" class="stack">
      <label for="file">{label}</label>
      <input id="file" name="file" type="file" accept={accept} required />
      <button>{button}</button>
    </form>
  )
  const imagesPage = async (c: C, problem?: string) => show(c, t('Images'), (
    <>
      <p>{t('For the logo and for blocks. Everyone who has an image’s address can see it.')}</p>
      <FileForm action="/admin/images" label={t('Image file')} accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" button={t('Upload')} />
      <ul class="gallery">
        {(await images.list()).map((i) => (
          <li>
            <img src={`/images/${i.file}`} alt="" loading="lazy" />
            <span>{i.name}</span>
            <form method="post" action={`/admin/images/${i.file}/remove`}><button class="link">{t('Delete')}</button></form>
          </li>
        ))}
      </ul>
    </>
  ), problem)
  app.get('/admin/images', (c) => imagesPage(c))
  app.post('/admin/images', async (c) => {
    const upload = (await web.form(c)).file('file')
    const json = c.req.header('accept') === 'application/json'
    try {
      if (!upload?.size) throw new Error(t('Choose an image.'))
      await images.add(new Uint8Array(await upload.arrayBuffer()), upload.name)
    } catch (err) {
      return json ? c.json({ problem: errorText(err) }, 400) : imagesPage(c, errorText(err))
    }
    return json ? c.json({ images: await images.list() }) : saved(c, '/admin/images')
  })
  app.post('/admin/images/:file/remove', async (c) =>
    ((await images.remove(c.req.param('file'))) ? saved(c, '/admin/images') : imagesPage(c, t('That image is in use. Remove it from the blocks, pages or logo first.'))))

  // Themes

  const themesPage = async (c: C, problem?: string) => {
    const list = await themes.list()
    const s = forum.settings.all
    return show(c, t('Themes'), (
      <>
        <p>{t('A theme sets the look and the layout. Changes you make stay with the theme you made them in, also when it is updated.')}</p>
        <MarketLink c={c} kind="theme" forum={forum} list={list.map((x) => ({ ...x, name: x.theme.name }))} />
        <ul class="list">
          {list.map(({ theme, bundled, active, ...x }) => (
            <li>
              <div>
                <h2>{theme.name} {active && <span class="tag">{t('In use')}</span>}</h2>
                <p>{t(theme.description)}</p>
                <FromMarket kind="theme" id={theme.id} x={x} />
                {!active && (
                  <div class="row">
                    <form method="post" action={`/admin/themes/${theme.id}/use`}><button class="button">{t('Use this theme')}</button></form>
                    {!bundled && <form method="post" action={`/admin/themes/${theme.id}/remove`}><button class="link">{t('Remove, with my changes in it')}</button></form>}
                  </div>
                )}
              </div>
              <p class="meta">{theme.version}{bundled && <><br />{t('Comes with Phurmur')}</>}</p>
            </li>
          ))}
        </ul>
        <h2>{t('Install or update from a file')}</h2>
        <p>{t('A theme holds no program code, and the admin pages never use it, so you can always change back.')}</p>
        <FileForm action="/admin/themes/install" label={t('Zip file')} accept=".zip" button={t('Install')} />
        <h2>{t('Save your design as a theme')}</h2>
        <p>{t('A file with your look, layout, images and CSS, to share or to use on another forum. Your own pages, HTML blocks and chosen sections stay here.')}</p>
        <form method="post" action="/admin/themes/export" class="stack">
          <Field name="name" label={t('Name of the theme')} value={s.name} required maxlength={60} />
          <Field name="version" label={t('Version')} value="1.0.0" required maxlength={30} />
          <Field name="description" label={t('Description')} maxlength={300} />
          <button>{t('Download')}</button>
        </form>
      </>
    ), problem)
  }
  app.get('/admin/themes', (c) => themesPage(c))
  app.post('/admin/themes/install', async (c) => {
    const upload = (await web.form(c)).file('file')
    try {
      if (!upload) throw new Error(t('Choose a zip file.'))
      await themes.install(new Uint8Array(await upload.arrayBuffer()))
    } catch (err) {
      return themesPage(c, errorText(err))
    }
    return saved(c, '/admin/themes')
  })
  app.post('/admin/themes/export', async (c) => {
    const v = (await web.form(c)).values('name', 'version', 'description')
    const id = slugify(v.name).slice(0, 31).replace(/-+$/, '')
    if (!/^[a-z][a-z0-9-]+$/.test(id) || v.name.length > 60) return themesPage(c, t('Give the theme a name that starts with a letter a–z.'))
    if (!/^\d+\.\d+\.\d+$/.test(v.version)) return themesPage(c, t('The version must look like 1.2.3.'))
    if ((await themes.list()).some((x) => x.bundled && x.theme.id === id)) return themesPage(c, t('A theme with that name comes with Phurmur. Choose another.'))
    const zip = await themes.export({ ...v, id, description: v.description.slice(0, 300) })
    return c.body(zip as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${id}-${v.version}.zip"`,
    })
  })
  app.post('/admin/themes/:id/use', async (c) => {
    try {
      await themes.use(c.req.param('id'))
    } catch (err) {
      return themesPage(c, errorText(err))
    }
    return saved(c, '/admin/themes')
  })
  app.post('/admin/themes/:id/remove', async (c) =>
    ((await themes.remove(c.req.param('id'))) ? saved(c, '/admin/themes') : themesPage(c, t('That theme can’t be removed.'))))
}
