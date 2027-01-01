import { restarting, restartSoon } from '../admin/system.tsx'
import { receiveFile } from '../backup/receive.ts'
import { sameSecret } from '../core/crypto.ts'
import { t } from '../core/i18n.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Field, Problem } from '../web/parts.tsx'
import { hasUsers, validEmail, validPassword, validUsername } from './queries.ts'

export function setupRoutes(app: App, web: Web, setupCode: string) {
  const { forum } = web

  const show = (c: C, v: Record<string, string> = {}, problem?: string) => web.page(c, t('Set up your forum'), (
    <>
      <h1>{t('Set up your forum')}</h1>
      <p>{t('This creates the first admin account. The setup code is in Phurmur’s log.')}</p>
      <Problem text={problem} />
      <form method="post" class="stack">
        <Field name="code" label={t('Setup code')} value={v.code} required autocomplete="off" />
        <Field name="name" label={t('Forum name')} value={v.name} required maxlength={60} />
        <Field name="username" label={t('Your username')} value={v.username} required maxlength={30} autocomplete="username" />
        <Field name="email" label={t('Your email')} value={v.email} type="email" required maxlength={254} autocomplete="email" />
        <Field name="password" label={t('Password (at least 12 characters)')} type="password" required minlength={12} maxlength={200} autocomplete="new-password" />
        <button>{t('Create forum')}</button>
      </form>
      <p><a href="/setup/restore">{t('Or restore a backup of a forum you already have')}</a></p>
    </>
  ), problem ? 400 : 200)

  // Moving a forum to a new server

  const restorePage = (c: C, problem?: string) => web.page(c, t('Restore a backup'), (
    <>
      <h1>{t('Restore a backup')}</h1>
      <p>{t('Brings back a forum from a backup, with its members and settings. Afterwards you sign in with the account you had there.')}</p>
      <Problem text={problem} />
      <form method="post" enctype="multipart/form-data" class="stack">
        <Field name="code" label={t('Setup code')} required autocomplete="off" />
        <label for="file">{t('File that ends with .tar.gz')}</label>
        <input id="file" name="file" type="file" accept=".gz" required />
        <button>{t('Restore')}</button>
      </form>
      <h2>{t('A large backup')}</h2>
      <p>{t('Copy the file to the folder “backups” in the data folder on the server, and type its name here.')}</p>
      <form method="post" action="/setup/restore-file" class="stack">
        <Field name="code" label={t('Setup code')} required autocomplete="off" />
        <Field name="name" label={t('File name')} required placeholder="phurmur-….tar.gz" />
        <button>{t('Restore this file')}</button>
      </form>
    </>
  ), problem ? 400 : 200)
  app.get('/setup/restore', async (c) => ((await hasUsers(forum.sql)) ? web.notFound(c) : restorePage(c)))
  app.post('/setup/restore', async (c) => {
    if (await hasUsers(forum.sql)) return web.notFound(c)
    if (!web.limits.signIn.take(web.address(c))) return web.tooMany(c)
    try {
      // The code comes before the file, so nobody else can fill the disk.
      const got = await receiveFile(c.req.raw, forum.config.backupDir, ({ code }) => (
        sameSecret(code ?? '', setupCode) ? undefined : t('The setup code is wrong. Use the newest one in the log.')))
      if ('problem' in got) return restorePage(c, got.problem)
      await forum.backups.plan(got.file)
    } catch (err) {
      return restorePage(c, err instanceof Error ? err.message : String(err))
    }
    restartSoon(web)
    return restarting(web, c)
  })
  app.post('/setup/restore-file', async (c) => {
    if (await hasUsers(forum.sql)) return web.notFound(c)
    if (!web.limits.signIn.take(web.address(c))) return web.tooMany(c)
    const f = await web.form(c)
    if (!sameSecret(f.get('code'), setupCode)) return restorePage(c, t('The setup code is wrong. Use the newest one in the log.'))
    try {
      await forum.backups.plan(f.get('name'))
    } catch (err) {
      return restorePage(c, err instanceof Error ? err.message : String(err))
    }
    restartSoon(web)
    return restarting(web, c)
  })

  app.get('/setup', async (c) => ((await hasUsers(forum.sql)) ? web.notFound(c) : show(c)))
  app.post('/setup', async (c) => {
    if (await hasUsers(forum.sql)) return web.notFound(c)
    if (!web.limits.signIn.take(web.address(c))) return web.tooMany(c)
    const f = await web.form(c)
    const v = f.values('code', 'name', 'username', 'email')
    const password = f.keep('password')
    const problem = !sameSecret(v.code, setupCode) ? t('The setup code is wrong. Use the newest one in the log.')
      : !v.name || v.name.length > 60 ? t('Give the forum a name of at most 60 characters.')
      : credentialProblem({ ...v, password })
    if (problem) return show(c, v, problem)
    const id = await forum.setUp({ ...v, password })
    if (!id) return web.notFound(c)
    await web.startSession(c, id)
    return c.redirect('/admin/guide', 303)
  })
}

export function credentialProblem(v: { username: string; email: string; password: string }): string | undefined {
  return !validUsername(v.username) ? t('A username is 2 to 30 letters, numbers, - or _.')
    : !validEmail(v.email) ? t('That email address doesn’t look right.')
    : !validPassword(v.password) ? t('The password must have between 12 and 200 characters.')
    : undefined
}
