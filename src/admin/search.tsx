import { t } from '../core/i18n.ts'
import { aiChoices, newKey, readByAi, type AiChoice } from '../forum/engines.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Check, Field, Select } from '../web/parts.tsx'
import { createShell } from './shell.tsx'

const MAX_DESCRIPTION = 300
/** The code of a service that wants proof of who runs the site, also from the whole tag it tells people to copy. */
const codeOf = (text: string) => /content=["']([^"']*)["']/.exec(text.slice(0, 500))?.[1] ?? text
const isCode = (text: string) => !text || /^[\w=.-]{8,120}$/.test(text)

/** How search engines and AI services see the forum. */
export function searchAdminRoutes(app: App, web: Web) {
  const { forum } = web
  const { show, saved } = createShell(web)

  const page = async (c: C, v?: Record<string, string>, problem?: string) => {
    const s = forum.settings.all
    const all = await forum.images.list()
    const on = (name: 'searchable' | 'indexNow') => (v ? v[name] === 'yes' : s[name])
    return show(c, t('Search and AI'), (
      <form method="post" class="stack">
        <p>{t('How people find the forum through search engines and AI services. They only ever get what visitors can see.')}</p>
        <Field name="description" label={t('What the forum is about')} rows={3} maxlength={MAX_DESCRIPTION} value={v?.description ?? s.description}
          help={t('One or two sentences. Search engines show them below the name, and so do other sites when someone shares the front page.')} />
        <Select name="shareImage" label={t('Picture for shared links')} value={v?.shareImage ?? s.shareImage} options={[['', t('None')], ...all.map((i): [string, string] => [i.file, i.name])]}
          help={t('For pages without a picture of their own. 1200 by 630 pixels fits most places. Upload it under Images first.')} />
        <h2>{t('Who may use it')}</h2>
        <Check name="searchable" label={t('Search engines may show the forum')} checked={on('searchable')} />
        <p class="meta">{t('When this is off, search engines are asked to leave the forum out and AI services to stay away. People who have the address can still open it.')}</p>
        <Select name="ai" label={t('AI services, such as ChatGPT, Claude and Perplexity')} value={v?.ai ?? s.ai} options={[
          ['all', t('May answer with what the forum says, and learn from it')], ['answers', t('May answer with what the forum says, but not learn from it')], ['none', t('May do neither')],
        ]} help={t('This is a request, which the well-known services say they follow. The AI answers in Google and Bing come with being in those search engines.')} />
        <h2>{t('Search engines')}</h2>
        <Check name="indexNow" label={t('Tell search engines about new and changed topics at once')} checked={on('indexNow')} />
        <p class="meta">{t('Sends the addresses of public topics to indexnow.org, which passes them on to Bing and others. Google doesn’t take part, and reads the sitemap instead.')}</p>
        <Field name="verifyGoogle" label={t('Code from Google Search Console')} value={v?.verifyGoogle ?? s.verifyGoogle} help={t('Choose “HTML tag” there and paste it here, to prove that the forum is yours. Then give it the address of the sitemap.')} />
        <Field name="verifyBing" label={t('Code from Bing Webmaster Tools')} value={v?.verifyBing ?? s.verifyBing} />
        <button>{t('Save')}</button>
        <h2>{t('What they read')}</h2>
        <ul>
          <li><a href="/robots.txt">/robots.txt</a>: {t('who may read what')}</li>
          {s.searchable && <li><a href="/sitemap.xml">/sitemap.xml</a>: {t('every public page')}</li>}
          {readByAi(forum) && <li><a href="/llms.txt">/llms.txt</a>: {t('an overview for AI services. Every public topic is also there as plain text, with .md after its address.')}</li>}
        </ul>
      </form>
    ), problem)
  }

  app.get('/admin/search', (c) => page(c))
  app.post('/admin/search', async (c) => {
    const f = await web.form(c)
    const v: Record<string, string> = f.values('description', 'shareImage', 'searchable', 'ai', 'indexNow', 'verifyGoogle', 'verifyBing')
    const description = v.description!.replace(/\s+/g, ' ')
    const [verifyGoogle, verifyBing] = [codeOf(v.verifyGoogle!), codeOf(v.verifyBing!)]
    if (description.length > MAX_DESCRIPTION) return page(c, v, t('Use at most {n} characters to say what the forum is about.', { n: MAX_DESCRIPTION }))
    if (v.shareImage && !(await forum.images.list()).some((i) => i.file === v.shareImage)) return page(c, v, t('That image is gone. Choose another one.'))
    if (!isCode(verifyGoogle) || !isCode(verifyBing)) return page(c, v, t('That doesn’t look like a code from a search engine. Copy the whole tag.'))
    const ai: AiChoice = aiChoices.find((x) => x === v.ai) ?? 'all'
    const indexNow = v.indexNow === 'yes'
    await forum.settings.save(forum.sql, {
      description, shareImage: v.shareImage!, searchable: v.searchable === 'yes', ai, verifyGoogle, verifyBing, indexNow,
      ...(indexNow && !forum.settings.all.indexNowKey ? { indexNowKey: newKey() } : {}),
    })
    return saved(c, '/admin/search')
  })
}
