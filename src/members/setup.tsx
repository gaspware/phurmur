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
    </>
  ), problem ? 400 : 200)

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
    return c.redirect('/admin', 303)
  })
}

export function credentialProblem(v: { username: string; email: string; password: string }): string | undefined {
  return !validUsername(v.username) ? t('A username is 2 to 30 letters, numbers, - or _.')
    : !validEmail(v.email) ? t('That email address doesn’t look right.')
    : !validPassword(v.password) ? t('The password must have between 12 and 200 characters.')
    : undefined
}
