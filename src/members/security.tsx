import { encodeQR } from 'qr'
import { hashToken, checkPassword } from '../core/crypto.ts'
import type { Forum } from '../core/forum.ts'
import { t, tn } from '../core/i18n.ts'
import { mailReady } from '../core/mail.ts'
import { ALGORITHMS, bytes, checkAnswer, readClient, readNew, rpId } from '../core/passkey.ts'
import { matchCode, newSecret, otpAddress } from '../core/totp.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Field, Notice, Problem, Time } from '../web/parts.tsx'
import { version } from '../web/version.ts'
import { passwordsOn } from './outside.ts'
import { createToken, findAccount, findToken, takeToken } from './queries.ts'
import { newCodes, removeWay, setApp, takeCode, twoStepOf } from './two-step.ts'

/** How long after showing who you are you can change how the account is protected. */
const PROVED_FOR = 15 * 60_000
export const proved = (c: C) => c.var.who.user!.provedAt.getTime() > Date.now() - PROVED_FOR
const afterProof = (next: string | undefined) => (next === '/account/keys' || next === '/account/email' ? next : '/account/two-step')
type Question = { what: 'sign-in' | 'second' | 'prove' | 'add'; userId: string | null; next?: string }

/** So that someone who didn't do it themselves finds out. */
export async function tellChange(forum: Forum, email: string, what: string, path = '/account/two-step') {
  if (!mailReady(forum.settings.all)) return
  const { name } = forum.settings.all
  await forum.mail({
    to: email, subject: t('The protection of your account at {name} changed', { name }),
    text: `${what}\n\n${t('If it wasn’t you, sign in, change your password and look here: {url}', { url: forum.config.origin + path })}`,
  })
}

/** A button that public/passkey.js shows where the browser knows passkeys. */
export const PasskeyButton = ({ what, label, next, named }: { what: Question['what']; label: string; next?: string; named?: boolean }) => (
  <>
    <form class="stack" data-passkey={what} data-failed={t('That didn’t work, or it was stopped. Try again.')} hidden>
      <p class="problem" role="alert" hidden></p>
      {next && <input type="hidden" name="next" value={next} />}
      {named && <Field name="name" label={t('Name of the passkey')} maxlength={40} required placeholder={t('My phone')} />}
      <button class={named ? undefined : 'quiet'}>{label}</button>
    </form>
    <script type="module" src={`/passkey.js?v=${version}`}></script>
  </>
)

/** The second step when signing in, and everything about it on the account page. */
export function securityRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql, vault, config } = forum

  const CodeField = ({ recovery }: { recovery: boolean }) => (
    <Field name="code" label={t('Code')} required maxlength={30} autocomplete="one-time-code"
      help={recovery ? t('Six numbers from your app, or one of your recovery codes.') : t('Six numbers from your app.')} />
  )

  // The second step when signing in

  const pending = async (c: C) => findToken<{ next: string }>(sql, 'second', web.cookie.get(c, 'second') ?? '')
  const tooOld = (c: C) => web.message(c, 400, t('Sign in again'), t('That took too long. Start over on the sign-in page.'))
  const finish = async (c: C) => {
    const done = await takeToken<{ next: string }>(sql, 'second', web.cookie.get(c, 'second') ?? '')
    web.cookie.clear(c, 'second')
    if (!done) return null
    await web.startSession(c, done.userId!)
    return web.localPath(done.data.next)
  }
  const secondPage = async (c: C, userId: string, problem?: string) => {
    const ways = await twoStepOf(sql, userId)
    return web.page(c, t('One more step'), (
      <>
        <h1>{t('One more step')}</h1>
        <Problem text={problem} />
        {ways.passkeys.length > 0 && <PasskeyButton what="second" label={t('Use a passkey')} />}
        <form method="post" class="stack">
          <CodeField recovery />
          <button>{t('Sign in')}</button>
        </form>
        <p class="meta">{t('Lost your phone and your recovery codes? An admin can turn this step off for you.')}</p>
      </>
    ), problem ? 401 : 200)
  }
  app.get('/sign-in/second', async (c) => {
    const token = await pending(c)
    return token ? secondPage(c, token.userId!) : c.redirect('/sign-in')
  })
  app.post('/sign-in/second', async (c) => {
    const token = await pending(c)
    if (!token) return tooOld(c)
    const key = `second ${token.userId}`
    if (!web.limits.signIn.take(key)) return web.tooMany(c)
    const used = await takeCode(sql, vault, token.userId!, (await web.form(c)).get('code'))
    if (!used) return secondPage(c, token.userId!, t('That code is wrong or has been used. Wait for the next one.'))
    web.limits.signIn.clear(key)
    const next = await finish(c)
    return next === null ? tooOld(c) : c.redirect(next, 303)
  })

  // Showing once more who you are

  const markProved = (c: C) => sql`UPDATE sessions SET proved_at = now() WHERE token_hash = ${hashToken(web.cookie.get(c, 'session')!)}`
  const provePage = async (c: C, problem?: string) => {
    const user = c.var.who.user!
    const ways = await twoStepOf(sql, user.id)
    return web.page(c, t('Is it you?'), (
      <>
        <h1>{t('Is it you?')}</h1>
        <p>{t('This changes your account, so show once more who you are.')}</p>
        <Problem text={problem} />
        {ways.passkeys.length > 0 && <PasskeyButton what="prove" label={t('Use a passkey')} next={afterProof(c.req.query('next'))} />}
        {user.twoStep || (user.hasPassword && passwordsOn(forum)) ? (
          <form method="post" class="stack">
            {user.twoStep ? <CodeField recovery /> : <Field name="password" label={t('Password')} type="password" required maxlength={200} autocomplete="current-password" />}
            <button>{t('Continue')}</button>
          </form>
        ) : (
          <form method="post" action="/sign-out"><p>{t('Sign out, and then in again. After that you have 15 minutes.')}</p><button class="button">{t('Sign out')}</button></form>
        )}
      </>
    ), problem ? 400 : 200)
  }
  app.get('/account/prove', (c) => (c.var.who.user ? provePage(c) : web.toSignIn(c)))
  app.post('/account/prove', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    if (!web.limits.signIn.take(`second ${user.id}`)) return web.tooMany(c)
    const f = await web.form(c)
    const ok = user.twoStep ? await takeCode(sql, vault, user.id, f.get('code'))
      : passwordsOn(forum) && (await checkPassword(f.keep('password'), (await findAccount(sql, { id: user.id }))?.passwordHash))
    if (!ok) return provePage(c, user.twoStep ? t('That code is wrong or has been used. Wait for the next one.') : t('The password is wrong.'))
    web.limits.signIn.clear(`second ${user.id}`)
    await markProved(c)
    return c.redirect(afterProof(c.req.query('next')), 303)
  })

  // Under Account

  const tell = (email: string, what: string) => tellChange(forum, email, what)
  const Small = ({ action, label, name, value }: { action: string; label: string; name?: string; value?: string }) => (
    <form method="post" action={`/account/two-step/${action}`}>{name && <input type="hidden" name={name} value={value} />}<button class="link">{label}</button></form>
  )
  const overview = async (c: C) => {
    const user = c.var.who.user!
    const ways = await twoStepOf(sql, user.id)
    const on = ways.app || ways.passkeys.length > 0
    const [others] = await sql<{ n: number }[]>`SELECT count(*)::int - 1 AS n FROM sessions WHERE user_id = ${user.id} AND expires_at > now()`
    return web.page(c, t('Two-step sign-in'), (
      <>
        <nav class="crumbs" aria-label={t('Where you are')}><a href="/account">{t('Account')}</a></nav>
        <h1>{t('Two-step sign-in')}</h1>
        {c.req.query('required') !== undefined && !on && <Problem text={t('Those who run this forum have to use two-step sign-in. Set up one of these to continue.')} />}
        {c.req.query('saved') !== undefined && <Notice text={t('Saved.')} />}
        <p>{on ? t('It is on. Your password alone isn’t enough to sign in.') : t('With this, someone who finds out your password still can’t sign in as you. Set up an app, a passkey, or both.')}</p>
        {on && ways.codes === 0 && (
          <div class="problem"><p>{t('You have no recovery codes. Without them you are locked out when you lose your phone.')}</p><Small action="codes" label={t('Make recovery codes')} /></div>
        )}
        <h2>{t('App with codes')}</h2>
        {ways.app ? <div class="row"><span>{t('Your app gives you the codes.')}</span><Small action="app-off" label={t('Stop using the app')} /></div>
          : <p>{t('An app on your phone, such as Aegis, 2FAS or your password manager, shows a new code every 30 seconds.')} <a href="/account/two-step/app">{t('Set up an app')}</a></p>}
        <h2>{t('Passkeys')}</h2>
        <p>{t('Your phone, computer or security key signs you in with a fingerprint, face or PIN. You don’t need your password then.')}</p>
        {ways.passkeys.length > 0 && (
          <ul class="list">
            {ways.passkeys.map((k) => (
              <li>
                <div>{k.name}<p class="meta">{t('Added')} <Time at={k.createdAt} day />{k.usedAt && <> · {t('Last used')} <Time at={k.usedAt} /></>}</p></div>
                <Small action="passkey-off" name="id" value={k.id} label={t('Remove')} />
              </li>
            ))}
          </ul>
        )}
        {ways.passkeys.length < 20 && <PasskeyButton what="add" label={t('Add a passkey')} named />}
        <p class="meta" data-no-passkeys>{t('Your browser can’t add passkeys here. It needs JavaScript and an address with https.')}</p>
        {on && ways.codes > 0 && (
          <>
            <h2>{t('Recovery codes')}</h2>
            <div class="row"><span>{tn('{n} code left.', '{n} codes left.', ways.codes)}</span><Small action="codes" label={t('Make new ones')} /></div>
          </>
        )}
        <h2>{t('Where you are signed in')}</h2>
        {others!.n > 0 ? <div class="row"><span>{tn('Here and in {n} other place.', 'Here and in {n} other places.', others!.n)}</span><Small action="sign-out-others" label={t('Sign out everywhere else')} /></div> : <p>{t('Only here.')}</p>}
      </>
    ))
  }
  const codesPage = (c: C, codes: string[]) => web.page(c, t('Recovery codes'), (
    <>
      <h1>{t('Recovery codes')}</h1>
      <p>{t('Each of these signs you in once when you don’t have your phone. Print them or keep them in a password manager. They aren’t shown again.')}</p>
      <ul class="codes">{codes.map((code) => <li><code>{code}</code></li>)}</ul>
      <p><a class="button" href="/account/two-step">{t('I have saved them')}</a></p>
    </>
  ))

  /** For signed-in members who showed who they are a moment ago. */
  const guarded = (handler: (c: C) => Response | Promise<Response>) => async (c: C) =>
    !c.var.who.user ? web.toSignIn(c) : proved(c) ? handler(c) : c.redirect('/account/prove', 303)

  app.get('/account/two-step', (c) => (c.var.who.user ? overview(c) : web.toSignIn(c)))

  const appPage = (c: C, secret: string, problem?: string) => {
    const user = c.var.who.user!
    const address = otpAddress(forum.settings.all.name, user.username, secret)
    const squares = encodeQR(address, 'raw')
    const path = squares.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('')
    return web.page(c, t('Set up an app'), (
      <>
        <nav class="crumbs" aria-label={t('Where you are')}><a href="/account">{t('Account')}</a> › <a href="/account/two-step">{t('Two-step sign-in')}</a></nav>
        <h1>{t('Set up an app')}</h1>
        <Problem text={problem} />
        <p>{t('Scan this with the app, and type the code it shows.')}</p>
        <svg class="qr" viewBox={`0 0 ${squares.length} ${squares.length}`} role="img" aria-label={t('The key as a picture to scan')}><path d={path} /></svg>
        <p>{t('On this phone?')} <a href={address}>{t('Open it in the app')}</a>. {t('Or type this key:')} <code>{secret.match(/.{4}/g)!.join(' ')}</code></p>
        <form method="post" action="/account/two-step/app" class="stack">
          <input type="hidden" name="key" value={vault.seal(JSON.stringify({ secret, user: user.id, at: Date.now() }))} />
          <CodeField recovery={false} />
          <button>{t('Turn on')}</button>
        </form>
      </>
    ), problem ? 400 : 200)
  }
  app.get('/account/two-step/app', guarded((c) => appPage(c, newSecret())))
  app.post('/account/two-step/app', guarded(async (c) => {
    const user = c.var.who.user!
    const f = await web.form(c)
    let key: { secret: string; user: string; at: number }
    try {
      key = JSON.parse(vault.open(f.get('key')))
    } catch {
      return appPage(c, newSecret())
    }
    if (key.user !== user.id || key.at < Date.now() - 60 * 60_000) return appPage(c, newSecret())
    const step = matchCode(key.secret, f.get('code').replace(/\s/g, ''))
    if (step === null) return appPage(c, key.secret, t('That code is wrong. Check that the clock of your phone is right, and type the newest code.'))
    await setApp(sql, user.id, vault.seal(key.secret), step)
    await tell(user.email, t('An app with codes was added to your account.'))
    return (await twoStepOf(sql, user.id)).codes ? c.redirect('/account/two-step?saved', 303) : codesPage(c, await newCodes(sql, user.id))
  }))
  app.post('/account/two-step/codes', guarded(async (c) => {
    const user = c.var.who.user!
    if (!user.twoStep) return c.redirect('/account/two-step', 303)
    return codesPage(c, await newCodes(sql, user.id))
  }))
  app.post('/account/two-step/app-off', guarded(async (c) => {
    const user = c.var.who.user!
    await removeWay(sql, user.id, 'app')
    await tell(user.email, t('The app with codes was removed from your account.'))
    return c.redirect('/account/two-step?saved', 303)
  }))
  app.post('/account/two-step/passkey-off', guarded(async (c) => {
    const user = c.var.who.user!
    await removeWay(sql, user.id, { passkey: (await web.form(c)).get('id') })
    await tell(user.email, t('A passkey was removed from your account.'))
    return c.redirect('/account/two-step?saved', 303)
  }))
  app.post('/account/two-step/sign-out-others', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    await sql`DELETE FROM sessions WHERE user_id = ${user.id} AND token_hash <> ${hashToken(web.cookie.get(c, 'session')!)}`
    return c.redirect('/account/two-step?saved', 303)
  })

  // Passkeys, for public/passkey.js

  const no = (c: C, problem = t('That didn’t work, or it was stopped. Try again.')) => c.json({ problem }, 400)
  app.post('/passkeys/ask', async (c) => {
    const { user } = c.var.who
    const f = await web.form(c)
    const what = f.get('what') as Question['what']
    if (!web.limits.passkey.take(user?.id ?? web.address(c))) return no(c, t('Wait a while and try again.'))
    const userId = what === 'second' ? (await pending(c))?.userId ?? null : user?.id ?? null
    if (what === 'sign-in' ? !passwordsOn(forum) : !['second', 'prove', 'add'].includes(what) || !userId) return no(c)
    if (what === 'add' && !proved(c)) return c.json({ next: '/account/prove' })
    const keys = userId && what !== 'sign-in' ? (await twoStepOf(sql, userId)).passkeys.map((k) => k.id) : []
    const question: Question = { what, userId: what === 'sign-in' ? null : userId, next: f.get('next') || undefined }
    const challenge = await createToken(sql, 'passkey', 10, null, question)
    if (what !== 'add') return c.json({ get: { challenge, rpId: rpId(config), allow: keys, userVerification: what === 'sign-in' ? 'required' : 'preferred' } })
    return c.json({ create: {
      challenge, rp: { id: rpId(config), name: forum.settings.all.name }, user: { id: Buffer.from(user!.id).toString('base64url'), name: user!.username, displayName: user!.username },
      algorithms: ALGORITHMS, exclude: keys,
    } })
  })

  app.post('/passkeys/answer', async (c) => {
    const { user } = c.var.who
    const f = await web.form(c)
    const [client, authenticator] = [bytes(f.get('client')), bytes(f.get('authenticator'))]
    try {
      const adding = f.has('publicKey')
      const question = (await takeToken<Question>(sql, 'passkey', readClient(client, adding ? 'webauthn.create' : 'webauthn.get', config)))?.data
      if (!question || adding !== (question.what === 'add')) return no(c)
      const { what, userId } = question
      if (what === 'add') {
        if (!user || user.id !== userId || !proved(c)) return no(c)
        const publicKey = bytes(f.get('publicKey'))
        const { id, counter } = readNew({ authenticator, publicKey }, config)
        const name = f.get('name').slice(0, 40) || t('Passkey')
        if (!(await sql`INSERT INTO passkeys (id, user_id, name, public_key, counter) VALUES (${id}, ${user.id}, ${name}, ${publicKey}, ${counter}) ON CONFLICT DO NOTHING`).count) return no(c)
        await tell(user.email, t('The passkey “{name}” was added to your account.', { name }))
        return c.json({ next: '/account/two-step?saved' })
      }
      const [known] = await sql<{ id: string; userId: string; publicKey: Buffer; counter: string }[]>`
        SELECT k.id, k.user_id AS "userId", k.public_key AS "publicKey", k.counter FROM passkeys k JOIN users u ON u.id = k.user_id
        WHERE k.id = ${f.get('id')} AND u.email_confirmed_at IS NOT NULL`
      if (!known || (userId && known.userId !== userId)) return no(c, t('This passkey isn’t known here.'))
      if (what === 'prove' && user?.id !== userId) return no(c)
      if (what === 'second' && (await pending(c))?.userId !== userId) return no(c)
      const { verified, counter } = checkAnswer({ publicKey: known.publicKey, counter: Number(known.counter) }, { authenticator, client, signature: bytes(f.get('signature')) }, config)
      await sql`UPDATE passkeys SET counter = ${counter}, used_at = now() WHERE id = ${known.id}`
      if (what === 'prove') {
        await markProved(c)
        return c.json({ next: afterProof(question.next) })
      }
      if (what === 'second') return c.json({ next: (await finish(c)) ?? '/sign-in' })
      // Having the device and unlocking it are two steps already, so there is no second one.
      if (!verified || !passwordsOn(forum)) return no(c)
      await web.startSession(c, known.userId)
      return c.json({ next: web.localPath(question.next) })
    } catch {
      return no(c)
    }
  })
}
