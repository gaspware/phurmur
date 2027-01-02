import type { Child } from 'hono/jsx'
import { checkPassword, hashPassword } from '../core/crypto.ts'
import { inLanguage, isLanguage, languageNames, t, tn } from '../core/i18n.ts'
import { groupName } from '../core/permissions.ts'
import { mailReady } from '../core/mail.ts'
import { MAX_AVATAR } from '../core/uploads.ts'
import { listIgnored, mayBeIgnored, setIgnored } from './ignores.ts'
import { openSections } from '../forum/engines.ts'
import { findTopics, listSections, topicPath } from '../forum/queries.ts'
import { WatchButton, watches } from '../forum/watching.tsx'
import type { App, C, Web } from '../web/context.tsx'
import { listWarnings } from '../moderation/queries.ts'
import { Icon } from '../web/icons.tsx'
import { version } from '../web/version.ts'
import { Author, Avatar, Check, Field, Notice, Problem, Time } from '../web/parts.tsx'
import { deleteMember, exportMember } from './data.ts'
import { countDevices } from './devices.ts'
import * as outside from './outside.ts'
import {
  createToken, createUser, endSession, findAccount, findMember, findRenamed, findToken, setPassword, takeToken, usernameTaken,
  validEmail, validPassword, validUsername, suggestMembers, type Account,
} from './queries.ts'
import { PasskeyButton, securityRoutes } from './security.tsx'
import { isAnswer } from './spam.ts'
import { credentialProblem } from './setup.tsx'

export function memberRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql, config } = forum
  const settings = () => forum.settings.all
  const passwordsOn = () => outside.passwordsOn(forum)
  securityRoutes(app, web)
  const signUpOn = () => settings().signUp && passwordsOn() && mailReady(settings())
  const outsideLabel = () => settings().oidcLabel || t('another account')

  const say = (c: C, title: string, ...text: string[]) =>
    web.page(c, title, <><h1>{title}</h1>{text.map((p) => <p>{p}</p>)}</>)
  const formPage = (c: C, title: string, problem: string | undefined, fields: Child, button: string, after?: Child) =>
    web.page(c, title, (
      <>
        <h1>{title}</h1>
        <Problem text={problem} />
        <form method="post" class="stack">{fields}<button>{button}</button></form>
        {after}
      </>
    ), problem ? 400 : 200)
  const NewPassword = ({ label = t('Password (at least 12 characters)') }) => (
    <Field name="password" label={label} type="password" required minlength={12} maxlength={200} autocomplete="new-password" />
  )

  // Signing in and out

  const signInPage = (c: C, next: string, name = '', problem?: string) => web.page(c, t('Sign in'), (
    <>
      <h1>{t('Sign in')}</h1>
      <Problem text={problem} />
      {outside.outsideReady(forum) && (
        <form method="post" action="/auth/start">
          <input type="hidden" name="next" value={next} />
          <button class="button">{t('Sign in with {service}', { service: outsideLabel() })}</button>
        </form>
      )}
      {passwordsOn() && (
        <form method="post" action="/sign-in" class="stack">
          <input type="hidden" name="next" value={next} />
          <Field name="name" label={t('Username or email')} value={name} required maxlength={254} autocomplete="username" />
          <Field name="password" label={t('Password')} type="password" required maxlength={200} autocomplete="current-password" />
          <button>{t('Sign in')}</button>
          {mailReady(settings()) && <p><a href="/forgot">{t('Forgot your password?')}</a></p>}
        </form>
      )}
      {passwordsOn() && <PasskeyButton what="sign-in" label={t('Sign in with a passkey')} next={next} />}
      {signUpOn() && <p>{t('New here?')} <a href="/sign-up">{t('Create an account')}</a></p>}
    </>
  ), problem ? 401 : 200)

  app.get('/sign-in', (c) => {
    const next = web.localPath(c.req.query('next'))
    return c.var.who.user ? c.redirect(next) : signInPage(c, next)
  })
  app.post('/sign-in', async (c) => {
    if (!passwordsOn()) return web.notFound(c)
    const f = await web.form(c)
    const next = web.localPath(f.get('next'))
    const from = web.address(c)
    if (!web.limits.signIn.take(from)) return web.tooMany(c)
    const account = await findAccount(sql, { name: f.get('name') })
    if (!(await checkPassword(f.keep('password'), account?.passwordHash)) || !account) {
      return signInPage(c, next, f.get('name'), t('Wrong name or password.'))
    }
    if (!account.confirmed) return signInPage(c, next, f.get('name'), t('Open the link in the email we sent you first.'))
    web.limits.signIn.clear(from)
    return web.enter(c, account.id, next)
  })
  app.post('/sign-out', async (c) => {
    const token = web.cookie.get(c, 'session')
    if (token) await endSession(sql, token)
    web.cookie.clear(c, 'session')
    return c.redirect('/', 303)
  })

  // Signing up with email

  const signUpPage = (c: C, v: Record<string, string> = {}, problem?: string) => {
    const { signUpQuestions } = settings()
    const asked = Math.floor(Math.random() * signUpQuestions.length)
    return formPage(c, t('Create an account'), problem, (
      <>
        <Field name="username" label={t('Username')} value={v.username} required maxlength={30} autocomplete="username" help={t('Everyone can see it.')} />
        <Field name="email" label={t('Email')} value={v.email} type="email" required maxlength={254} autocomplete="email" help={t('Only the admins can see it.')} />
        <NewPassword />
        {signUpQuestions.length > 0 && (
          <>
            <input type="hidden" name="question" value={asked} />
            <Field name="answer" label={signUpQuestions[asked]!.question} required maxlength={200} autocomplete="off" help={t('This keeps out programs that send spam.')} />
          </>
        )}
        {/* Programs that fill in everything give themselves away here. */}
        <div class="unseen" aria-hidden="true"><label>{t('Leave this empty')} <input name="website" tabindex={-1} autocomplete="off" /></label></div>
      </>
    ), t('Create account'))
  }

  const checkMail = (c: C) => say(c, t('Check your email'), t('We have sent you a message. Open the link in it to continue.'))

  app.get('/sign-up', (c) => (signUpOn() ? signUpPage(c) : web.notFound(c)))
  app.post('/sign-up', async (c) => {
    if (!signUpOn()) return web.notFound(c)
    const f = await web.form(c)
    const v = { ...f.values('username', 'email'), password: f.keep('password') }
    const problem = credentialProblem(v)
    if (problem) return signUpPage(c, v, problem)
    const { signUpQuestions } = settings()
    if (signUpQuestions.length) {
      if (!web.limits.signIn.take(`question ${web.address(c)}`)) return web.tooMany(c)
      const asked = /^\d{1,3}$/.test(f.get('question')) ? signUpQuestions[Number(f.get('question'))] : undefined
      if (!asked || !isAnswer(asked, f.get('answer'))) return signUpPage(c, v, t('That answer isn’t right. Here is another try.'))
    }
    if (!web.limits.mail.take(web.address(c))) return web.tooMany(c)
    // Nobody's inbox should fill up because many strangers type their address.
    if (f.get('website') || !web.limits.mail.take(`to ${v.email.toLowerCase()}`)) return checkMail(c)
    const refused = await forum.spam.refuses(v.email, web.ip(c))
    if (refused) return signUpPage(c, v, refused)
    const existing = await findAccount(sql, { email: v.email })
    if (existing?.confirmed) {
      // The page says the same as for a new address and takes as long, so it doesn't reveal who is a member.
      await hashPassword(v.password)
      await inLanguage(existing.language, () => forum.mail({
        to: existing.email,
        subject: t('You already have an account at {name}', { name: settings().name }),
        text: t('Someone tried to create an account with this address, but you already have one.\n\nSign in: {url}\n\nIf it wasn’t you, you can ignore this message.', { url: `${config.origin}/sign-in` }),
      }))
      return checkMail(c)
    }
    if (existing) await sql`DELETE FROM users WHERE id = ${existing.id} AND email_confirmed_at IS NULL`
    const id = await createUser(sql, { ...v, confirmed: false })
    if (!id) return signUpPage(c, v, t('That username is taken.'))
    const token = await createToken(sql, 'confirm', 3 * 24 * 60, id)
    await forum.mail({
      to: v.email,
      subject: t('Confirm your account at {name}', { name: settings().name }),
      text: t('Welcome, {username}!\n\nOpen this link and enter your password to finish: {url}\n\nIt works for three days. If you didn’t sign up, you can ignore this message.', { username: v.username, url: `${config.origin}/confirm/${token}` }),
    })
    return checkMail(c)
  })

  // The password is asked for again. Otherwise someone could sign up with another person's
  // address and own password, and that person would confirm the account for them.
  const confirmPage = (c: C, problem?: string) => formPage(c, t('Confirm your account'), problem,
    <Field name="password" label={t('The password you chose')} type="password" required maxlength={200} autocomplete="current-password" />,
    t('Confirm'))
  const badLink = (c: C) => web.message(c, 404, t('This link no longer works'), t('It is too old or has been used. Ask for a new one.'))

  app.get('/confirm/:token', async (c) => ((await findToken(sql, 'confirm', c.req.param('token'))) ? confirmPage(c) : badLink(c)))
  app.post('/confirm/:token', async (c) => {
    const token = await findToken(sql, 'confirm', c.req.param('token'))
    const account = token && (await findAccount(sql, { id: token.userId! }))
    if (!account) return badLink(c)
    if (!web.limits.signIn.take(web.address(c))) return web.tooMany(c)
    if (!(await checkPassword((await web.form(c)).keep('password'), account.passwordHash))) {
      return confirmPage(c, t('That is not the password this account was made with. If you didn’t choose one, use “Forgot your password?” on the sign-in page.'))
    }
    if (!(await takeToken(sql, 'confirm', c.req.param('token')))) return badLink(c)
    await sql`UPDATE users SET email_confirmed_at = now() WHERE id = ${account.id}`
    await forum.memberJoined(account.id)
    await web.startSession(c, account.id)
    return c.redirect('/', 303)
  })

  // A forgotten password

  app.get('/forgot', (c) => {
    if (!mailReady(settings()) || !passwordsOn()) return web.notFound(c)
    return formPage(c, t('Forgot your password?'), undefined,
      <Field name="email" label={t('Email')} type="email" required maxlength={254} autocomplete="email" />, t('Send me a link'))
  })
  app.post('/forgot', async (c) => {
    if (!mailReady(settings()) || !passwordsOn()) return web.notFound(c)
    if (!web.limits.mail.take(web.address(c))) return web.tooMany(c)
    const account = await findAccount(sql, { email: (await web.form(c)).get('email') })
    if (account && web.limits.mail.take(`to ${account.email.toLowerCase()}`)) await sendReset(account)
    return say(c, t('Check your email'), t('If there is an account with that address, we have sent it a link.'))
  })
  async function sendReset(account: Account) {
    const token = await createToken(sql, 'reset', 60, account.id)
    await inLanguage(account.language, () => forum.mail({
      to: account.email,
      subject: t('Choose a new password at {name}', { name: settings().name }),
      text: t('Open this link to choose a new password: {url}\n\nIt works for one hour. If you didn’t ask for it, you can ignore this message.', { url: `${config.origin}/reset/${token}` }),
    }))
  }

  const resetPage = (c: C, problem?: string) => formPage(c, t('Choose a new password'), problem, <NewPassword />, t('Save password'))
  app.get('/reset/:token', async (c) => ((await findToken(sql, 'reset', c.req.param('token'))) ? resetPage(c) : badLink(c)))
  app.post('/reset/:token', async (c) => {
    const password = (await web.form(c)).keep('password')
    if (!validPassword(password)) return resetPage(c, t('The password must have between 12 and 200 characters.'))
    const token = await takeToken(sql, 'reset', c.req.param('token'))
    if (!token) return badLink(c)
    const before = await findAccount(sql, { id: token.userId! })
    await setPassword(sql, token.userId!, password)
    if (!before?.confirmed) await forum.memberJoined(token.userId!)
    return web.enter(c, token.userId!, '/')
  })

  // Signing in through an outside account service

  app.post('/auth/start', async (c) => {
    if (!outside.outsideReady(forum)) return web.notFound(c)
    const f = await web.form(c)
    const link = f.has('link') && !!c.var.who.user
    try {
      const { url, attempt } = await outside.begin(forum, web.localPath(f.get('next')), link)
      web.cookie.set(c, 'attempt', JSON.stringify(attempt), 600)
      // A redirect from a form counts as part of it, and form-action only allows this site.
      return c.html(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${url.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"><title>…</title>`)
    } catch (err) {
      forum.report('outside sign-in', err)
      return web.message(c, 500, t('Signing in failed'), t('The account service didn’t answer. Try again in a moment.'))
    }
  })

  app.get('/auth/callback', async (c) => {
    const saved = web.cookie.get(c, 'attempt')
    if (!outside.outsideReady(forum) || !saved) return badLink(c)
    web.cookie.clear(c, 'attempt')
    let who: outside.Identity
    let attempt: outside.Attempt
    try {
      attempt = JSON.parse(saved)
      who = await outside.finish(forum, new URL(c.req.url).search, attempt)
    } catch (err) {
      forum.report('outside sign-in', err)
      return web.message(c, 400, t('Signing in failed'), t('The account service didn’t accept the sign-in. Try again.'))
    }
    const [known] = await sql<{ userId: string }[]>`SELECT user_id AS "userId" FROM outside_accounts
      WHERE issuer = ${who.issuer} AND subject = ${who.subject}`
    const { user } = c.var.who
    if (attempt.link && user) {
      if (known && known.userId !== user.id) {
        return web.message(c, 400, t('Already connected'), t('That account is connected to another member.'))
      }
      await sql`INSERT INTO outside_accounts (issuer, subject, user_id)
        VALUES (${who.issuer}, ${who.subject}, ${user.id}) ON CONFLICT DO NOTHING`
      return c.redirect('/account')
    }
    if (known) {
      return web.enter(c, known.userId, web.localPath(attempt.next))
    }
    if (!validEmail(who.email) || !who.emailVerified) {
      return web.message(c, 400, t('Your email isn’t confirmed'), t('Confirm your email address at {service} first, then sign in again.', { service: outsideLabel() }))
    }
    // Never joined to an existing account by email alone: that would trust the outside
    // service with every account here.
    const existing = await findAccount(sql, { email: who.email })
    if (existing?.confirmed) {
      return web.message(c, 400, t('You already have an account'), t('Sign in with your password, then connect {service} under Account.', { service: outsideLabel() }))
    }
    const refused = await forum.spam.refuses(who.email, web.ip(c))
    if (refused) return web.message(c, 400, t('Signing in failed'), refused)
    const token = await createToken(sql, 'outside', 30, null, { ...who, next: attempt.next })
    web.cookie.set(c, 'join', token, 1800)
    return c.redirect('/join')
  })

  const joinPage = (c: C, username: string, problem?: string) => formPage(c, t('Choose a username'), problem,
    <Field name="username" label={t('Username')} value={username} required maxlength={30} autocomplete="username" help={t('Everyone can see it.')} />,
    t('Join'))
  app.get('/join', async (c) => {
    const pending = await findToken<outside.Identity>(sql, 'outside', web.cookie.get(c, 'join') ?? '')
    if (!pending) return badLink(c)
    const suggestion = pending.data.name.normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '').slice(0, 30)
    return joinPage(c, suggestion)
  })
  app.post('/join', async (c) => {
    const cookie = web.cookie.get(c, 'join') ?? ''
    const pending = await findToken<outside.Identity & { next: string }>(sql, 'outside', cookie)
    if (!pending) return badLink(c)
    const username = (await web.form(c)).get('username')
    if (!validUsername(username)) return joinPage(c, username, t('A username is 2 to 30 letters, numbers, - or _.'))
    const { issuer, subject, email } = pending.data
    const id = await sql.begin(async (tx) => {
      // The address is proven now, so an unfinished sign-up with it gives way.
      await tx`DELETE FROM users WHERE lower(email) = lower(${email}) AND email_confirmed_at IS NULL`
      const id = await createUser(tx, { username, email, password: null, confirmed: true })
      if (!id || !(await takeToken(tx, 'outside', cookie))) return null
      await tx`INSERT INTO outside_accounts (issuer, subject, user_id) VALUES (${issuer}, ${subject}, ${id})`
      return id
    })
    if (!id) return joinPage(c, username, (await usernameTaken(sql, username)) ? t('That username is taken.') : t('That didn’t work. Sign in again.'))
    web.cookie.clear(c, 'join')
    await forum.memberJoined(id)
    await web.startSession(c, id)
    return c.redirect(web.localPath(pending.data.next), 303)
  })

  // Your own account

  const emails = () => [
    ['all', t('about what I follow, mentions and quotes')], ['mentions', t('only when someone mentions or quotes me')], ['none', t('never')],
  ] as const
  const summaries = () => [['none', t('never')], ['daily', t('every day')], ['weekly', t('every week')]] as const
  const accountPage = async (c: C, problem?: string, notice?: string) => {
    const user = c.var.who.user!
    const [warnings, ignored, devices, { public: pushKey }] = await Promise.all([listWarnings(sql, user.id), listIgnored(sql, user.id), countDevices(sql, user.id), forum.devices.keys()])
    const connected = (await sql`SELECT 1 FROM outside_accounts WHERE user_id = ${user.id} AND issuer LIKE ${`${settings().oidcIssuer.replace(/\/$/, '')}%`}`).length > 0
    return web.page(c, t('Account'), (
      <>
        <h1>{t('Account')}</h1>
        <Problem text={problem} />
        <Notice text={notice} />
        <p>{t('Signed in as {username}, with {email}.', { username: user.username, email: user.email })}</p>
        <p><a href="/account/username">{t('Change username')}</a> · <a href="/account/email">{t('Change email address')}</a></p>
        {warnings.length > 0 && (
          <>
            <h2>{t('Warnings')}</h2>
            <ul>{warnings.map((w) => <li><Time at={w.createdAt} />: {w.reason}</li>)}</ul>
            {user.warnings > 0 && <form method="post" action="/account/warnings"><button class="button">{t('I have read this')}</button></form>}
          </>
        )}
        <p><a href="/drafts">{t('Your drafts')}</a> · <a href="/saved">{t('Saved posts')}</a> · <a href="/following">{t('What you follow')}</a></p>
        <h2>{t('Picture')}</h2>
        <div class="row">
          <Avatar name={user.username} src={user.avatar} />
          <form method="post" action="/account/avatar" enctype="multipart/form-data" class="row" data-avatar>
            <label for="image">{t('Square works best, at most 1 MB')}</label>
            <input id="image" name="image" type="file" accept="image/png,image/jpeg,image/webp,image/gif" />
            <button class="button">{t('Use this picture')}</button>
            {user.avatar && <button class="link" name="action" value="remove">{t('Remove picture')}</button>}
          </form>
          <script type="module" src={`/write.js?v=${version}`}></script>
        </div>
        <h2>{t('Preferences')}</h2>
        <form method="post" action="/account/preferences" class="stack">
          <Check name="autoFollow" label={t('Follow topics I write in')} checked={user.autoFollow} />
          <label for="emailAbout">{t('Also send me an email')}</label>
          <select id="emailAbout" name="emailAbout">
            {emails().map(([value, label]) => <option value={value} selected={value === user.emailAbout}>{label}</option>)}
          </select>
          <label for="summary">{t('Send me a summary of what I haven’t read')}</label>
          <select id="summary" name="summary">
            {summaries().map(([value, label]) => <option value={value} selected={value === user.summary}>{label}</option>)}
          </select>
          <label for="messagesFrom">{t('Who can start a private conversation with me')}</label>
          <select id="messagesFrom" name="messagesFrom">
            <option value="all">{t('Every member')}</option><option value="staff" selected={user.messagesFrom === 'staff'}>{t('Only moderators and admins')}</option>
          </select>
          {languageNames().length > 1 && (
            <>
              <label for="language">{t('Language')}</label>
              <select id="language" name="language">
                <option value="">{t('The same as the forum')}</option>
                {languageNames().map(([code, name]) => <option value={code} lang={code} selected={code === user.language}>{name}</option>)}
              </select>
            </>
          )}
          <Check name="showOnline" label={t('Show me in the list of who is online')} checked={user.showOnline} />
          <button>{t('Save')}</button>
        </form>
        <h2>{t('Notifications on this device')}</h2>
        <p>{t('Get a notification when something is new, also when the forum isn’t open.')}{devices > 0 && ` ${tn('It is on in {n} browser.', 'It is on in {n} browsers.', devices)}`}</p>
        <div data-push data-key={pushKey} data-denied={t('Your browser blocks notifications from this site. Allow them in its settings and try again.')}
          data-unsupported={t('This browser can’t show notifications from here.')} data-failed={t('That didn’t work. Try again.')}
          data-home-screen={t('On an iPhone or iPad, first choose Share and then Add to Home Screen, and open the forum from there.')}>
          <p class="problem" role="alert" hidden></p>
          <button type="button" class="button" data-do="on" hidden>{t('Turn on')}</button>
          <button type="button" class="button quiet" data-do="off" hidden>{t('Turn off')}</button>
        </div>
        <script type="module" src={`/push.js?v=${version}`}></script>
        {outside.outsideReady(forum) && (
          <>
            <h2>{outsideLabel()}</h2>
            {connected ? <p>{t('Connected. You can sign in with it.')}</p> : (
              <form method="post" action="/auth/start">
                <input type="hidden" name="link" value="yes" />
                <button class="button">{t('Connect {service}', { service: outsideLabel() })}</button>
              </form>
            )}
          </>
        )}
        {ignored.length > 0 && (
          <>
            <h2>{t('Members you ignore')}</h2>
            <ul>
              {ignored.map((x) => (
                <li><form method="post" action={`/u/${encodeURIComponent(x.username)}/ignore`} class="row">
                  <Author name={x.username} /><input type="hidden" name="back" value="account" /><button class="link" name="ignore" value="no">{t('Stop ignoring')}</button>
                </form></li>
              ))}
            </ul>
          </>
        )}
        <h2>{t('Two-step sign-in')}</h2>
        <p>{user.twoStep ? t('It is on.') : t('It is off. Turn it on to keep others out, even when they know your password.')} <a href="/account/two-step">{t('Apps, passkeys and other devices')}</a></p>
        {user.hasPassword && passwordsOn() && (
          <>
            <h2>{t('Change password')}</h2>
            <form method="post" action="/account/password" class="stack">
              <Field name="current" label={t('Current password')} type="password" required maxlength={200} autocomplete="current-password" />
              <NewPassword label={t('New password (at least 12 characters)')} />
              <button>{t('Change password')}</button>
            </form>
          </>
        )}
        {c.var.who.can('api.use') && (
          <>
            <h2>{t('Other programs')}</h2>
            <p><a href="/account/keys">{t('Keys for programs that read or write here for you')}</a></p>
          </>
        )}
        <h2>{t('Your data')}</h2>
        <p><a href="/account/data">{t('Download everything the forum has about you, or delete your account')}</a></p>
      </>
    ), problem ? 400 : 200)
  }
  app.get('/account', (c) => (c.var.who.user ? accountPage(c) : web.toSignIn(c)))
  app.post('/account/preferences', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const f = await web.form(c)
    const wanted = f.has('language') ? f.get('language') : (user.language ?? '')
    const code = isLanguage(wanted) ? wanted : null
    const about = emails().find(([value]) => value === f.get('emailAbout'))?.[0] ?? user.emailAbout
    await sql`UPDATE users SET show_online = ${f.has('showOnline')}, auto_follow = ${f.has('autoFollow')}, email_about = ${about}, language = ${code},
      summary = ${summaries().find(([value]) => value === f.get('summary'))?.[0] ?? user.summary},
      messages_from = ${f.has('messagesFrom') ? (f.get('messagesFrom') === 'staff' ? 'staff' : 'all') : user.messagesFrom} WHERE id = ${user.id}`
    user.language = code
    return inLanguage(code, () => accountPage(c, undefined, t('Saved.')))
  })
  // For public/push.js
  const text64 = (value: string) => Buffer.from(value, 'base64url')
  app.post('/account/push', async (c) => {
    const { user } = c.var.who
    if (!user) return c.json({}, 401)
    const f = await web.form(c)
    if (!web.limits.upload.take(`push ${user.id}`)) return c.json({}, 429)
    const good = await forum.devices.add(user.id, web.cookie.get(c, 'session')!, { endpoint: f.get('endpoint'), publicKey: text64(f.get('publicKey')), secret: text64(f.get('secret')) })
    // Shows at once that it works.
    if (good) void forum.devices.tell(user.id, { title: t('Notifications are on'), body: settings().name, path: '/account', tag: 'test' }, f.get('endpoint')).catch((err) => forum.report('push', err))
    return c.json({}, good ? 200 : 400)
  })
  app.post('/account/push/known', async (c) => {
    const { user } = c.var.who
    return c.json({ known: !!user && (await sql`SELECT 1 FROM push_devices WHERE user_id = ${user.id} AND endpoint = ${(await web.form(c)).get('endpoint')}`).length > 0 })
  })
  app.post('/account/push/off', async (c) => {
    const { user } = c.var.who
    if (user) await forum.devices.remove(user.id, (await web.form(c)).get('endpoint'))
    return c.json({})
  })
  app.post('/account/avatar', async (c) => {
    const { user } = c.var.who
    if (!user || user.suspended) return web.notFound(c)
    const f = await web.form(c)
    const image = f.file('image')
    let file: string | null = null
    if (f.get('action') !== 'remove') {
      if (!image?.size) return accountPage(c, t('Choose an image first.'))
      if (!web.limits.upload.take(user.id)) return web.tooMany(c)
      try {
        file = await forum.uploads.add(user.id, new Uint8Array(await image.arrayBuffer()), MAX_AVATAR)
      } catch (err) {
        return accountPage(c, (err as Error).message)
      }
    }
    await sql`UPDATE users SET avatar = ${file} WHERE id = ${user.id}`
    return c.redirect('/account', 303)
  })
  app.post('/account/password', async (c) => {
    const { user } = c.var.who
    if (!user || !passwordsOn()) return web.notFound(c)
    const f = await web.form(c)
    if (!web.limits.signIn.take(`account ${user.id}`)) return web.tooMany(c)
    const account = await findAccount(sql, { id: user.id })
    if (!(await checkPassword(f.keep('current'), account?.passwordHash))) return accountPage(c, t('The current password is wrong.'))
    if (!validPassword(f.keep('password'))) return accountPage(c, t('The password must have between 12 and 200 characters.'))
    await setPassword(sql, user.id, f.keep('password'))
    await web.startSession(c, user.id)
    return accountPage(c, undefined, t('Your password is changed, and other devices are signed out.'))
  })

  // Taking your data with you, or leaving

  const dataPage = async (c: C, problem?: string) => {
    const user = c.var.who.user!
    return web.page(c, t('Your data'), (
      <>
        <h1>{t('Your data')}</h1>
        <Problem text={problem} />
        <h2>{t('Download')}</h2>
        <p>{t('A zip file with your profile, everything you wrote, your private messages, your images and your settings.')}</p>
        <form method="post" action="/account/data/download"><button class="button">{t('Download my data')}</button></form>
        <h2>{t('Delete your account')}</h2>
        {user.suspended ? <p>{t('You are suspended, so ask an admin to delete your account.')}</p> : (
          <form method="post" action="/account/data/delete" class="stack">
            <p>{t('Your profile, email address, drafts and notifications are deleted at once and can’t be brought back. What others quoted from you stays in their posts. Backups of the forum may still have your data until they are replaced.')}</p>
            <Check name="posts" label={t('Also delete everything I wrote')} checked={false} />
            <p class="meta">{t('Otherwise your posts and private messages stay, without your name. A topic that others answered stays either way, but without your text.')}</p>
            {user.hasPassword && passwordsOn()
              ? <Field name="password" label={t('Password')} type="password" required maxlength={200} autocomplete="current-password" />
              : <Field name="username" label={t('Type your username, {username}, to confirm', { username: user.username })} required maxlength={30} autocomplete="off" />}
            <button>{t('Delete my account')}</button>
          </form>
        )}
      </>
    ), problem ? 400 : 200)
  }
  app.get('/account/data', (c) => (c.var.who.user ? dataPage(c) : web.toSignIn(c)))
  app.post('/account/data/download', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    if (!web.limits.data.take(user.id)) return web.tooMany(c)
    return c.body(await exportMember(forum, user), 200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="my-data.zip"' })
  })
  app.post('/account/data/delete', async (c) => {
    const { user } = c.var.who
    if (!user || user.suspended) return web.notFound(c)
    const f = await web.form(c)
    if (!web.limits.signIn.take(`account ${user.id}`)) return web.tooMany(c)
    if (user.hasPassword && passwordsOn()) {
      const account = await findAccount(sql, { id: user.id })
      if (!(await checkPassword(f.keep('password'), account?.passwordHash))) return dataPage(c, t('The password is wrong.'))
    } else if (f.get('username') !== user.username) return dataPage(c, t('That is not your username.'))
    if (!(await deleteMember(forum, user, { posts: f.has('posts') }))) return dataPage(c, t('You are the only admin. Make someone else an admin first.'))
    web.cookie.clear(c, 'session')
    return web.message(c, 200, t('Your account is deleted'), t('Thank you for having been here.'))
  })

  // Profiles

  // For the visual editor, when someone writes an @
  app.get('/members/suggest', async (c) => {
    const { user } = c.var.who
    const q = c.req.query('q') ?? ''
    if (!user || !/^[\p{L}\p{N}_-]{1,30}$/u.test(q) || !web.limits.suggest.take(user.id)) return c.json([])
    return c.json(await suggestMembers(sql, q))
  })

  app.post('/u/:username/ignore', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const member = await findMember(sql, { username: c.req.param('username') })
    if (!member || member.id === user.id) return web.notFound(c)
    const f = await web.form(c)
    const on = f.get('ignore') === 'yes'
    if (on && !(await mayBeIgnored(forum, member.id))) return web.message(c, 403, t('You can’t ignore {name}', { name: member.username }), t('Moderators and admins have to be able to reach everyone.'))
    await setIgnored(sql, user.id, member.id, on)
    return c.redirect(f.get('back') === 'account' ? '/account' : `/u/${encodeURIComponent(member.username)}`, 303)
  })

  app.get('/u/:username', async (c) => {
    const member = await findMember(sql, { username: c.req.param('username') })
    if (!member) {
      const now = await findRenamed(sql, c.req.param('username'))
      return now ? c.redirect(`/u/${encodeURIComponent(now)}`) : web.notFound(c)
    }
    const visible = (await listSections(sql)).filter((s) => c.var.who.can('section.view', s.id)).map((s) => s.id)
    const topics = await findTopics(sql, { sections: visible, authorId: member.id, limit: 10 })
    const added = await sql<{ groupId: string }[]>`SELECT group_id AS "groupId" FROM user_groups WHERE user_id = ${member.id}`
    const groups = forum.permissions.groupsOf(added.map((g) => g.groupId)).filter((g) => g.system !== 'members' && !g.spaceId)
    const { user } = c.var.who
    const ignored = !!user && (await listIgnored(sql, user.id)).some((x) => x.id === member.id)
    const mayIgnore = ignored || (!!user && user.id !== member.id && (await mayBeIgnored(forum, member.id)))
    const [extra] = await forum.ext.slot('profile', [member], web.slotContext(c))
    const { origin } = forum.config
    const path = `/u/${encodeURIComponent(member.username)}`
    const open = openSections(forum)
    const [wrote] = await sql<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM posts p JOIN topics t ON t.id = p.topic_id
      WHERE p.author_id = ${member.id} AND p.state = 'shown' AND t.state = 'shown' AND t.section_id = ANY (${open}::bigint[])) AS any`
    return web.page(c, member.username, (
      <>
        <h1 class="row"><Avatar name={member.username} src={member.avatar} /> {member.username}</h1>
        <p class="meta">
          {t('Joined')} <Time at={member.createdAt} day />{groups.map((g) => <> <span class="tag">{groupName(g)}</span></>)}
        </p>
        {extra}
        {c.var.who.can('members.warn') && c.var.who.user!.id !== member.id && <p><a href={`/u/${encodeURIComponent(member.username)}/moderate`}>{t('Warn or suspend')}</a></p>}
        {ignored && <p>{t('You ignore {name}. Their topics stay out of your lists, their posts are folded, and you get no notifications about them.', { name: member.username })}</p>}
        {user && user.id !== member.id && (
          <div class="row">
            {c.var.who.can('message.send') && <a class="button" href={`/messages/new?to=${encodeURIComponent(member.username)}`}><Icon name="mail" />{t('Send a message')}</a>}
            {!ignored && <WatchButton kind="member" id={member.id} on={await watches(sql, user.id, 'member', member.id)} title={t('Hear about topics they start')} />}
            {mayIgnore && (
              <form method="post" action={`/u/${encodeURIComponent(member.username)}/ignore`}>
                <button class="button quiet" name="ignore" value={ignored ? 'no' : 'yes'} title={ignored ? undefined : t('You see less of what they write. They aren’t told.')}>{ignored ? t('Stop ignoring') : t('Ignore')}</button>
              </form>
            )}
          </div>
        )}
        <h2>{t('Latest topics')}</h2>
        {topics.length ? <ul>{topics.map((x) => <li><a href={topicPath(x)}>{x.title}</a></li>)}</ul> : <p>{t('None yet.')}</p>}
        <p><a href={`/search?order=newest&author=${encodeURIComponent(member.username)}`}>{t('Everything they wrote')}</a></p>
      </>
    ), 200, { page: 'profile', meta: {
      path, unlisted: !wrote!.any, image: member.avatar, description: t('What {name} wrote at {forum}', { name: member.username, forum: forum.settings.all.name }),
      data: user ? undefined : [{ '@type': 'ProfilePage', dateCreated: member.createdAt, mainEntity: { '@type': 'Person', name: member.username, url: origin + path, ...(member.avatar ? { image: origin + member.avatar } : {}) } }],
    } })
  })
}
