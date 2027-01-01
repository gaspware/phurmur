import { t, tn } from '../core/i18n.ts'
import { MAX_FILE_MB, parseTypes } from '../core/uploads.ts'
import { allTags, findTag, MAX_TAG, removeTag, renameTag, tagPath, tagSlug } from '../forum/tags.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Check, Field } from '../web/parts.tsx'
import { createShell } from './shell.tsx'

/** What people can put in posts, and the tags. */
export function writingAdminRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum
  const { show, saved } = createShell(web)

  const postsPage = (c: C, v?: Record<'fileTypes' | 'fileMb', string>, problem?: string) => {
    const s = forum.settings.all
    return show(c, t('Posts'), (
      <form method="post" class="stack">
        <h2>{t('Links')}</h2>
        <Check name="linkPreviews" label={t('Show what is behind a link, and play videos from YouTube and Vimeo')} checked={s.linkPreviews} />
        <p class="meta">{t('For links with a line to themselves. The forum reads the page once, so the other site learns nothing about your members. A video connects them to its site when they press Play.')}</p>
        <h2>{t('Files')}</h2>
        <Field name="fileTypes" label={t('Files members may attach, by the end of their name')} rows={3} value={v?.fileTypes ?? s.fileTypes.join(', ')} help={t('With commas between them. Leave it empty to allow only images.')} />
        <Field name="fileMb" label={t('Largest file, in MB')} type="number" required value={v?.fileMb ?? s.fileMb} help={t('At most {n}.', { n: MAX_FILE_MB })} />
        <p class="meta">{t('Anyone who has the address of a file can download it. Who may attach files is set under Groups.')}</p>
        <button>{t('Save')}</button>
      </form>
    ), problem)
  }
  app.get('/admin/posts', (c) => postsPage(c))
  app.post('/admin/posts', async (c) => {
    const f = await web.form(c)
    const v = f.values('fileTypes', 'fileMb')
    const types = parseTypes(v.fileTypes)
    if (!types) return postsPage(c, v, t('Write the ends of file names, such as pdf or zip, with commas between them.'))
    const fileMb = /^\d{1,3}$/.test(v.fileMb) ? Number(v.fileMb) : 0
    if (fileMb < 1 || fileMb > MAX_FILE_MB) return postsPage(c, v, t('The largest file must be from 1 to {n} MB.', { n: MAX_FILE_MB }))
    await forum.settings.save(sql, { linkPreviews: f.has('linkPreviews'), fileTypes: types, fileMb })
    return saved(c, '/admin/posts')
  })

  const tagsPage = async (c: C, problem?: string) => {
    const tags = await allTags(sql)
    return show(c, t('Tags'), (
      <>
        <p>{t('Members choose tags when they write a topic. Give a tag the name of another one to make them one tag.')}</p>
        {!tags.length ? <p>{t('There are no tags yet.')}</p> : (
          <ul class="list">
            {tags.map((x) => (
              <li>
                <form method="post" action={`/admin/tags/${x.id}`} class="row">
                  <input name="name" value={x.name} maxlength={MAX_TAG} required aria-label={t('Name of the tag {tag}', { tag: x.name })} />
                  <button class="button quiet">{t('Save')}</button>
                  <button class="link" name="action" value="remove">{t('Remove')}</button>
                </form>
                <p class="meta"><a href={tagPath(x)}>{tn('{n} topic', '{n} topics', x.topics)}</a></p>
              </li>
            ))}
          </ul>
        )}
      </>
    ), problem)
  }
  app.get('/admin/tags', (c) => tagsPage(c))
  app.post(`/admin/tags/:id${ID}`, async (c) => {
    const tag = await findTag(sql, { id: c.req.param('id') })
    if (!tag) return web.notFound(c)
    const f = await web.form(c)
    const name = f.get('name').replace(/\s+/g, ' ')
    if (f.get('action') === 'remove') await removeTag(sql, tag.id)
    else if (!tagSlug(name) || name.length > MAX_TAG || name.includes(',')) return tagsPage(c, t('A tag needs a letter or number, no comma, and at most {n} characters.', { n: MAX_TAG }))
    else await sql.begin((tx) => renameTag(tx, tag, name))
    return saved(c, '/admin/tags')
  })
}
