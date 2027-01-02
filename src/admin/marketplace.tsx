import type { Forum } from '../core/forum.ts'
import { t, tn } from '../core/i18n.ts'
import { isId } from '../marketplace/listing.ts'
import { readAddress, type FromMarketplace, type Kind } from '../marketplace/marketplace.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Field, Notice, Problem, Time } from '../web/parts.tsx'
import { createShell, errorText } from './shell.tsx'

const Install = ({ kind, id, label, quiet }: { kind: Kind; id: string; label: string; quiet?: boolean }) => (
  <form method="post" action={`/admin/marketplace/${kind}/${id}`}><button class={quiet ? 'button quiet' : 'button'}>{label}</button></form>
)

/** What the marketplace says about something that came from it. */
export const FromMarket = ({ kind, id, x }: { kind: Kind; id: string; x: FromMarketplace }) => (
  <>
    {x.withdrawn && <Problem text={t('This version should no longer be used: {reason}', { reason: x.withdrawn })} />}
    {x.latest && <div class="row"><Install kind={kind} id={id} label={t('Update to {version}', { version: x.latest })} /></div>}
  </>
)

type Installed = { name: string; bundled: boolean } & FromMarketplace
/** What a check just found. Updates are shown with what they are for, so this only counts them. */
const Found = ({ list, address }: { list: Installed[]; address: string }) => {
  const asked = list.filter((x) => x.source === address)
  const news = asked.filter((x) => x.latest).length
  const others = list.filter((x) => !x.bundled && x.source !== address).map((x) => x.name)
  return (
    <Notice text={[
      asked.length === 0 ? t('Nothing here came from the marketplace, so there was nothing to look for.')
        : news ? tn('{n} update is ready to install.', '{n} updates are ready to install.', news) : t('You have the newest version of everything that came from the marketplace.'),
      others.length > 0 && t('Not looked for, because they came from somewhere else: {names}. Find them in the marketplace to get updates.', { names: others.join(', ') }),
    ].filter(Boolean).join(' ')} />
  )
}
/** Looks for updates now, without waiting for the daily look. link leads to the marketplace, for the pages that aren't it. */
export const MarketLink = ({ c, kind, forum, list, link = true }: { c: C; kind: Kind; forum: Forum; list: Installed[]; link?: boolean }) => {
  const { address, settings } = { address: forum.marketplace.address, settings: forum.settings.all }
  return address ? (
    <>
      {c.req.query('looked') !== undefined && <Found list={list} address={address} />}
      <div class="row">
        {link && <a class="button" href={`/admin/marketplace?kind=${kind}`}>{kind === 'theme' ? t('Find themes') : t('Find extensions')}</a>}
        <form method="post" action="/admin/marketplace/check">
          {!link && <input type="hidden" name="back" value="marketplace" />}
          <button class="button quiet" name="kind" value={kind}>{t('Check for updates')}</button>
        </form>
        {settings.lastLooked && <span class="meta">{t('Last checked')} <Time at={new Date(settings.lastLooked)} /></span>}
      </div>
    </>
  ) : null
}

/** Finding, installing and updating extensions and themes. */
export function marketplaceRoutes(app: App, web: Web) {
  const { forum } = web
  const { marketplace } = forum
  const { show, saved } = createShell(web)
  const home = (kind: Kind) => (kind === 'theme' ? '/admin/themes' : '/admin/extensions')

  const page = async (c: C, problem?: string, typed?: string, kind: Kind = c.req.query('kind') === 'theme' ? 'theme' : 'extension') => {
    const words = (c.req.query('q') ?? '').trim().slice(0, 80)
    const { address } = marketplace
    const installed = new Map((kind === 'theme'
      ? (await forum.themes.list()).map((x) => ({ ...x, id: x.theme.id, name: x.theme.name, version: x.theme.version }))
      : (await forum.ext.list()).map((x) => ({ ...x, id: x.manifest.id, name: x.manifest.name, version: x.manifest.version }))).map((x) => [x.id, x]))
    let found: Awaited<ReturnType<typeof marketplace.browse>> = { items: [], total: 0 }
    let failed: string | undefined
    if (address) {
      try {
        found = await marketplace.browse(kind, words)
      } catch (err) {
        failed = errorText(err)
      }
    }
    const State = ({ id, version }: { id: string; version: string }) => {
      const x = installed.get(id)
      if (!x) return <Install kind={kind} id={id} label={t('Install {version}', { version })} />
      if (x.bundled) return <p class="meta">{t('Comes with Phurmur')}</p>
      if (x.source !== address) return <><p class="meta">{t('You have {version}, from somewhere else.', { version: x.version })}</p><Install kind={kind} id={id} label={t('Replace it with this one')} quiet /></>
      return x.latest ? <FromMarket kind={kind} id={id} x={{ ...x, withdrawn: null }} /> : <p class="meta">{t('Installed')}: {x.version}</p>
    }
    return show(c, t('Marketplace'), (
      <>
        {address && (
          <>
            <nav class="tabs" aria-label={t('What to find')}>
              <a href="/admin/marketplace" aria-current={kind === 'extension' ? 'page' : undefined}>{t('Extensions')}</a>
              <a href="/admin/marketplace?kind=theme" aria-current={kind === 'theme' ? 'page' : undefined}>{t('Themes')}</a>
            </nav>
            <MarketLink c={c} kind={kind} forum={forum} list={[...installed.values()]} link={false} />
            <p>{kind === 'theme'
              ? t('A theme holds no program code, and the admin pages never use it, so you can always change back.')
              : t('An extension runs with full access to the forum. Only install ones from people you trust.')}</p>
            <form class="search">
              {kind === 'theme' && <input type="hidden" name="kind" value="theme" />}
              <div><label for="q">{t('Search')}</label><input id="q" name="q" type="search" value={words} maxlength={80} /></div>
              <button class="button">{t('Search')}</button>
            </form>
            <Problem text={failed} />
            <ul class="list">
              {found.items.map((x) => (
                <li>
                  <div>
                    <h2>{x.name} {x.verified && <span class="tag">{t('Verified')}</span>}</h2>
                    <p>{x.description}</p>
                    <p class="meta">
                      {[x.author && t('By {name}', { name: x.author }), x.license].filter(Boolean).join(' · ')}{' '}
                      {x.homepage && <a href={x.homepage} rel="noopener noreferrer">{t('Website')}</a>}
                    </p>
                  </div>
                  <div class="aside"><State id={x.id} version={x.version} /></div>
                </li>
              ))}
            </ul>
            {!failed && !found.items.length && <p>{words ? t('Nothing found.') : kind === 'theme' ? t('There are no themes here yet.') : t('There are no extensions here yet.')}</p>}
            {found.total > 100 && <p class="meta">{t('Only the first 100 are shown. Search to find the others.')}</p>}
          </>
        )}
        <h2>{t('Where to look')}</h2>
        <form method="post" action="/admin/marketplace/address" class="stack">
          <Field name="address" label={t('Address of the marketplace')} value={typed ?? address} type="url" maxlength={200}
            help={t('Leave empty to turn it off. Once a day this forum asks it for new versions of what you installed from there. It sends nothing about the forum.')} />
          <button>{t('Save')}</button>
        </form>
      </>
    ), problem)
  }
  app.get('/admin/marketplace', (c) => page(c))

  app.post('/admin/marketplace/address', async (c) => {
    const typed = (await web.form(c)).get('address')
    const address = readAddress(typed)
    if (address === null) return page(c, t('The address must start with https://.'), typed)
    try {
      if (address && address !== marketplace.address) await marketplace.browse('extension', '', address)
    } catch (err) {
      return page(c, errorText(err), typed)
    }
    await forum.settings.save(forum.sql, { marketplace: address })
    return saved(c, '/admin/marketplace')
  })

  app.post('/admin/marketplace/check', async (c) => {
    const f = await web.form(c)
    const kind: Kind = f.get('kind') === 'theme' ? 'theme' : 'extension'
    try {
      await marketplace.check()
    } catch (err) {
      return page(c, errorText(err), undefined, kind)
    }
    return c.redirect(f.get('back') === 'marketplace' ? `/admin/marketplace?kind=${kind}&looked` : `${home(kind)}?looked`, 303)
  })

  app.post('/admin/marketplace/:kind/:id', async (c) => {
    const { kind, id } = c.req.param()
    if ((kind !== 'extension' && kind !== 'theme') || !isId(id)) return web.notFound(c)
    try {
      await marketplace.install(kind, id)
    } catch (err) {
      return page(c, errorText(err), undefined, kind)
    }
    // The next step for an extension is there: seeing what it may do, and turning it on.
    return kind === 'extension' ? c.redirect(`/admin/extensions/${id}`, 303) : saved(c, '/admin/themes')
  })
}
