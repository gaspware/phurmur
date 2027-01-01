import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { raw } from 'hono/html'
import type { Backup } from '../backup/backups.ts'
import { receiveFile } from '../backup/receive.ts'
import { t } from '../core/i18n.ts'
import { renderMarkdown } from '../core/markdown.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Check, Problem, Time } from '../web/parts.tsx'
import { version } from '../web/version.ts'
import { createShell, errorText } from './shell.tsx'

export const fileSize = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`)
export const backupName = (b: Backup) => ({ manual: t('Made by an admin'), daily: t('Daily'), upgrade: t('Before an upgrade, without files'), uploaded: t('Uploaded') })[b.kind]

/** Versions and backups. */
export function systemRoutes(app: App, web: Web) {
  const { forum } = web
  const { backups, updates, sql } = forum
  const { show, saved } = createShell(web)
  let making: Promise<unknown> | null = null
  let failed: string | null = null

  const page = async (c: C, problem?: string) => {
    const s = forum.settings.all
    const list = await backups.list()
    const release = updates.available
    const extra = (await forum.ext.list()).filter((x) => x.enabled && !x.bundled).map((x) => x.manifest.name)
    return show(c, t('Updates and backups'), (
      <>
        <h2>{t('Version')}</h2>
        {release ? (
          <div class="panel">
            <h3>{t('Phurmur {version} is out. You have {current}.', { version: release.version, current: version })}</h3>
            {release.notes && <details><summary>{t('What is new')}</summary><div>{raw(renderMarkdown(release.notes))}</div></details>}
            <p>{t('Install it on the server: get the new version and start the forum again, or press Redeploy in Coolify. The forum makes a backup of its database before it changes anything.')} <a href={release.url} rel="noopener noreferrer">{t('Read more')}</a></p>
            {extra.length > 0 && <p>{t('These extensions don’t come with Phurmur, so check that they work with it: {names}.', { names: extra.join(', ') })}</p>}
          </div>
        ) : <p>{t('This is Phurmur {version}.', { version })} {updates.address && s.checkVersion && t('No newer one has been found.')}</p>}
        {updates.address && <form method="post" action="/admin/system/check"><button class="button quiet">{t('Check for updates')}</button></form>}

        <h2>{t('Backups')}</h2>
        <p>{t('A backup holds everything: posts, members, settings, images, themes and extensions. Keep a copy somewhere else, because these are on the same server as the forum. Keep it private as well. It has everyone’s email address and the key to stored passwords.')}</p>
        <Problem text={failed && t('The last backup failed: {reason}', { reason: failed })} />
        {making ? <p role="status">{t('A backup is being made.')} <a href="/admin/system">{t('Look again')}</a></p>
          : <form method="post" action="/admin/system/backup"><button class="button">{t('Back up now')}</button></form>}
        {list.length > 0 && (
          <ul class="list">
            {list.map((b) => (
              <li>
                <div>
                  <h3><Time at={b.at} exact /></h3>
                  <p class="meta">{[backupName(b), b.version && t('version {version}', { version: b.version }), fileSize(b.size)].filter(Boolean).join(' · ')}</p>
                </div>
                <div class="row">
                  <a href={`/admin/system/backups/${b.file}`}>{t('Download')}</a>
                  <a href={`/admin/system/backups/${b.file}/restore`}>{t('Restore')}</a>
                  <form method="post" action={`/admin/system/backups/${b.file}/remove`}><button class="link">{t('Delete')}</button></form>
                </div>
              </li>
            ))}
          </ul>
        )}
        <h2>{t('Add a backup from another server')}</h2>
        <form method="post" action="/admin/system/upload" enctype="multipart/form-data" class="stack">
          <label for="file">{t('File that ends with .tar.gz')}</label>
          <input id="file" name="file" type="file" accept=".gz" required />
          <button>{t('Upload')}</button>
        </form>

        <h2>{t('Every day')}</h2>
        <form method="post" action="/admin/system/settings" class="stack">
          <Check name="dailyBackup" label={t('Make a backup, and keep the newest three')} checked={s.dailyBackup} />
          {updates.address && <Check name="checkVersion" label={t('Look for a new version of Phurmur')} checked={s.checkVersion} />}
          <button>{t('Save')}</button>
        </form>
      </>
    ), problem)
  }
  app.get('/admin/system', (c) => page(c))
  app.post('/admin/system/settings', async (c) => {
    const f = await web.form(c)
    await forum.settings.save(sql, { dailyBackup: f.has('dailyBackup'), ...(updates.address && { checkVersion: f.has('checkVersion') }) })
    return saved(c, '/admin/system')
  })
  app.post('/admin/system/check', async (c) => {
    try {
      await updates.check()
    } catch (err) {
      return page(c, errorText(err))
    }
    return c.redirect('/admin/system?checked', 303)
  })
  app.post('/admin/system/backup', async (c) => {
    if (!making) {
      failed = null
      making = backups.create(sql, 'manual').catch((err) => {
        forum.report('backup', err)
        failed = errorText(err)
      }).finally(() => (making = null))
      // A small forum is done before the page shows. A large one goes on in the background.
      await Promise.race([making, new Promise((resolve) => setTimeout(resolve, 5000).unref())])
    }
    return c.redirect('/admin/system', 303)
  })
  app.post('/admin/system/upload', async (c) => {
    try {
      const got = await receiveFile(c.req.raw, forum.config.backupDir, () => undefined)
      if ('problem' in got) return page(c, got.problem)
    } catch (err) {
      return page(c, errorText(err))
    }
    return c.redirect('/admin/system', 303)
  })

  const find = async (c: C) => (await backups.list()).find((b) => b.file === c.req.param('file'))
  app.get('/admin/system/backups/:file', async (c) => {
    const b = await find(c)
    const path = b && backups.path(b.file)
    if (!path) return web.notFound(c)
    return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream, 200, {
      'Content-Type': 'application/gzip', 'Content-Length': String((await stat(path)).size), 'Content-Disposition': `attachment; filename="${b!.file}"`,
    })
  })
  app.post('/admin/system/backups/:file/remove', async (c) => {
    const b = await find(c)
    if (!b) return web.notFound(c)
    await backups.remove(b.file)
    return c.redirect('/admin/system', 303)
  })
  const restorePage = (c: C, b: Backup, problem?: string) => show(c, t('Restore a backup'), (
    <>
      <p>{t('From')} <Time at={b.at} exact />. {backupName(b)}.</p>
      <p>{b.kind === 'upgrade'
        ? t('The database goes back to how it was then, and everything written since is gone. Images, themes and extensions stay as they are.')
        : t('The whole forum goes back to how it was then. Everything written or changed since is gone.')}</p>
      <p>{t('The forum makes a backup of how it is now, starts again and is away for a moment. Everyone has to sign in again, with the password they had then.')}</p>
      <form method="post" class="stack">
        <Check name="sure" label={t('Replace the forum with this backup')} checked={false} />
        <button>{t('Restore')}</button>
      </form>
    </>
  ), problem)
  app.get('/admin/system/backups/:file/restore', async (c) => {
    const b = await find(c)
    return b ? restorePage(c, b) : web.notFound(c)
  })
  app.post('/admin/system/backups/:file/restore', async (c) => {
    const b = await find(c)
    if (!b) return web.notFound(c)
    if (!(await web.form(c)).has('sure')) return restorePage(c, b, t('Tick the box to confirm.'))
    try {
      await backups.create(sql, 'manual')
      await backups.plan(b.file)
    } catch (err) {
      return restorePage(c, b, errorText(err))
    }
    restartSoon(web)
    return restarting(web, c)
  })
}

/** After the answer is on its way. */
export const restartSoon = (web: Web) => void setTimeout(() => web.forum.restart(), 500)
export const restarting = (web: Web, c: C) => web.message(c, 200, t('The forum is starting again'), t('Wait a minute, then open the front page and sign in. If something went wrong, the forum’s log and your notifications say what.'))
