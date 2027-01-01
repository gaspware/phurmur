import { inLanguage, t } from '../core/i18n.ts'
import { mailReady } from '../core/mail.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Field, Problem, Time } from '../web/parts.tsx'
import { changeEmail, changeUsername, createToken, findAccount, findToken, mayRenameAt, takeToken, validEmail, validUsername } from './queries.ts'
import { proved, tellChange } from './security.tsx'

/** Changing your own username and email address. Admins do it for others under Admin, Members. */
export function identityRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql, config } = forum

  const Back = () => <nav class="crumbs" aria-label={t('Where you are')}><a href="/account">{t('Account')}</a></nav>

  const namePage = async (c: C, value?: string, problem?: string) => {
    const user = c.var.who.user!
    const from = await mayRenameAt(sql, user.id)
    return web.page(c, t('Change username'), (
      <>
        <Back />
        <h1>{t('Change username')}</h1>
        <Problem text={problem} />
        {!forum.settings.all.renames ? <p>{t('Ask an admin to change your username.')}</p> : from ? <p>{t('You changed it recently. You can change it again from')} <Time at={from} exact />.</p> : (
          <form method="post" class="stack">
            <Field name="username" label={t('New username')} value={value ?? user.username} required maxlength={30} autocomplete="username" />
            <p class="meta">{t('What you wrote gets the new name, and links to the old one lead to you. Nobody else can take the old one. You can do this once every 30 days.')}</p>
            <button>{t('Change username')}</button>
          </form>
        )}
      </>
    ), problem ? 400 : 200)
  }
  app.get('/account/username', (c) => (c.var.who.user ? namePage(c) : web.toSignIn(c)))
  app.post('/account/username', async (c) => {
    const { user } = c.var.who
    if (!user || user.suspended || !forum.settings.all.renames || (await mayRenameAt(sql, user.id))) return web.notFound(c)
    const name = (await web.form(c)).get('username')
    if (!validUsername(name)) return namePage(c, name, t('A username is 2 to 30 letters, numbers, - or _.'))
    if (!web.limits.suggest.take(user.id)) return web.tooMany(c)
    if (!(await changeUsername(sql, user.id, user, name))) return namePage(c, name, t('That username is taken.'))
    return c.redirect('/account', 303)
  })

  const mailPage = (c: C, value?: string, problem?: string) => web.page(c, t('Change email address'), (
    <>
      <Back />
      <h1>{t('Change email address')}</h1>
      <p>{t('Now it is {email}.', { email: c.var.who.user!.email })}</p>
      <Problem text={problem} />
      {!mailReady(forum.settings.all) ? <p>{t('This forum can’t send email, so ask an admin to change it.')}</p> : (
        <form method="post" class="stack">
          <Field name="email" label={t('New email address')} type="email" value={value} required maxlength={254} autocomplete="email" help={t('We send a link to it. The address changes when you open the link.')} />
          <button>{t('Send me a link')}</button>
        </form>
      )}
    </>
  ), problem ? 400 : 200)
  const first = (c: C) => c.redirect('/account/prove?next=/account/email', 303)
  app.get('/account/email', (c) => (!c.var.who.user ? web.toSignIn(c) : proved(c) ? mailPage(c) : first(c)))
  app.post('/account/email', async (c) => {
    const { user } = c.var.who
    if (!user || !mailReady(forum.settings.all)) return web.notFound(c)
    if (!proved(c)) return first(c)
    const email = (await web.form(c)).get('email')
    const problem = !validEmail(email) ? t('That email address doesn’t look right.')
      : email === user.email ? t('That is the address you already have.') : await forum.spam.refuses(email, null)
    if (problem) return mailPage(c, email, problem)
    if (!web.limits.mail.take(`member ${user.id}`) || !web.limits.mail.take(`to ${email.toLowerCase()}`)) return web.tooMany(c)
    const { name } = forum.settings.all
    const other = await findAccount(sql, { email })
    if (other?.confirmed && other.id !== user.id) {
      // The page says the same, so it doesn't reveal who is a member.
      await inLanguage(other.language, () => forum.mail({
        to: other.email, subject: t('You already have an account at {name}', { name }),
        text: t('Someone tried to use this address for another account, but it belongs to yours. If it wasn’t you, you can ignore this message.'),
      }))
    } else {
      // Only the newest link works.
      await sql`DELETE FROM tokens WHERE user_id = ${user.id} AND purpose = 'email'`
      const token = await createToken(sql, 'email', 3 * 60, user.id, { email })
      await forum.mail({
        to: email, subject: t('Confirm your new address at {name}', { name }),
        text: t('Open this link to use this address for your account {username}: {url}\n\nIt works for three hours. If you didn’t ask for it, you can ignore this message.', { username: user.username, url: `${config.origin}/account/email/${token}` }),
      })
    }
    return web.message(c, 200, t('Check your email'), t('We have sent a message to {email}. Open the link in it to change your address.', { email }))
  })

  const old = (c: C) => web.message(c, 404, t('This link no longer works'), t('It is too old or has been used. Ask for a new one.'))
  // With a button, because some mail programs open every link.
  app.get('/account/email/:token', async (c) => {
    const token = await findToken<{ email: string }>(sql, 'email', c.req.param('token'))
    return !token ? old(c) : web.page(c, t('Change email address'), (
      <>
        <h1>{t('Change email address')}</h1>
        <form method="post"><p>{t('Use {email} from now on?', { email: token.data.email })}</p><button class="button">{t('Yes, change it')}</button></form>
      </>
    ))
  })
  app.post('/account/email/:token', async (c) => {
    const token = await takeToken<{ email: string }>(sql, 'email', c.req.param('token'))
    const account = token && (await findAccount(sql, { id: token.userId! }))
    if (!account || !(await changeEmail(sql, account.id, token.data.email))) return old(c)
    await inLanguage(account.language, () => tellChange(forum, account.email, t('The email address of your account was changed.'), '/account/email'))
    return web.message(c, 200, t('Done'), t('Your email address is now {email}.', { email: token.data.email }))
  })
}
