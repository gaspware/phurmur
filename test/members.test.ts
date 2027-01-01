import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { ORIGIN, PASSWORD, testForum, type TestForum } from './helpers.ts'

let f: TestForum
before(async () => {
  f = await testForum()
  await f.forum.settings.save(f.sql, { signUp: true, smtpHost: 'mail.test', mailFrom: 'forum@example.com' })
})
after(() => f.close())

const lastLink = async () => (await f.outbox()).at(-1)!.text.match(new RegExp(`${ORIGIN}(/\\S+)`))![1]!
const dee = { username: 'dee', email: 'dee@example.com', password: PASSWORD }

test('signing up needs the email and the password', async () => {
  const v = f.visitor()
  assert.equal((await v.post('/sign-up', { ...dee, password: 'short' })).status, 400)
  assert.equal((await v.post('/sign-up', { ...dee, username: 'ADA' })).status, 400)
  assert.match((await v.post('/sign-up', dee)).text, /Check your email/)
  assert.match((await v.signIn('dee')).text, /Open the link/)
  assert.equal((await v.get('/u/dee')).status, 404)
  const link = await lastLink()
  assert.equal((await v.post(link, { password: 'something else' })).status, 400)
  assert.equal((await v.post(link, { password: PASSWORD })).status, 303)
  assert.match((await v.get('/')).text, /Sign out/)
  assert.equal((await v.post(link, { password: PASSWORD })).status, 404)
})

test('signing up with a member’s address looks the same but only tells them', async () => {
  const res = await f.visitor().post('/sign-up', { username: 'eve', email: 'DEE@example.com', password: PASSWORD })
  assert.match(res.text, /Check your email/)
  assert.match((await f.outbox()).at(-1)!.subject, /already have an account/)
  assert.equal((await f.sql`SELECT 1 FROM users WHERE username = 'eve'`).length, 0)
})

test('someone else’s sign-up with your address can’t become your account', async () => {
  await f.visitor().post('/sign-up', { username: 'fay', email: 'fay@example.com', password: 'the attackers password' })
  const attack = await lastLink()
  const fay = f.visitor()
  assert.equal((await fay.post(attack, { password: PASSWORD })).status, 400)
  // The reset link proves the address and replaces the password.
  await fay.post('/forgot', { email: 'fay@example.com' })
  assert.equal((await fay.post(await lastLink(), { password: PASSWORD })).status, 303)
  assert.equal((await f.visitor().post('/sign-in', { name: 'fay', password: 'the attackers password' })).status, 401)
  assert.equal((await f.visitor().get(attack)).status, 404)
})

test('a reset ends other sessions, and says nothing about who is a member', async () => {
  const gil = await f.member('gil')
  const v = f.visitor()
  const known = await v.post('/forgot', { email: 'gil@example.com' })
  const link = await lastLink()
  const sent = (await f.outbox()).length
  const unknown = await v.post('/forgot', { email: 'nobody@example.com' })
  assert.equal(known.text, unknown.text)
  assert.equal((await f.outbox()).length, sent)
  assert.equal((await v.post(link, { password: 'a whole new password' })).status, 303)
  assert.doesNotMatch((await gil.get('/')).text, /Sign out/)
})

test('changing the password needs the current one', async () => {
  const hal = await f.member('hal')
  assert.equal((await hal.post('/account/password', { current: 'wrong', password: 'a whole new password' })).status, 400)
  assert.match((await hal.post('/account/password', { current: PASSWORD, password: 'a whole new password' })).text, /is changed/)
  assert.match((await hal.get('/')).text, /Sign out/)
})

// A small account service that signs in whoever the test names.
async function accountService() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256', use: 'sig' }
  let person: Record<string, unknown> = {}
  let nonce = ''
  let issuer = ''
  const server: Server = createServer(async (req, res) => {
    const json = (body: unknown) => res.setHeader('content-type', 'application/json').end(JSON.stringify(body))
    if (req.url === '/.well-known/openid-configuration') {
      return json({
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
      })
    }
    if (req.url === '/jwks') return json({ keys: [jwk] })
    const id_token = await new SignJWT({ ...person, nonce }).setProtectedHeader({ alg: 'RS256', kid: 'k' })
      .setIssuer(issuer).setAudience('phurmur').setIssuedAt().setExpirationTime('5m').sign(privateKey)
    return json({ access_token: 'a', token_type: 'bearer', expires_in: 300, id_token })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    issuer,
    server,
    /** Goes there and back as this person. */
    async signIn(v: ReturnType<TestForum['visitor']>, as: Record<string, unknown>, fields: Record<string, string> = {}) {
      person = as
      const start = await v.post('/auth/start', fields)
      const url = new URL(start.text.match(/url=([^"]+)"/)![1]!.replaceAll('&amp;', '&'))
      assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/auth/callback`)
      nonce = url.searchParams.get('nonce')!
      return v.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`)
    },
  }
}

test('signing in through an outside account service', async (tt) => {
  const service = await accountService()
  tt.after(() => service.server.close())
  assert.equal((await f.visitor().post('/auth/start')).status, 404)
  const settings = { oidcIssuer: service.issuer, oidcClientId: 'phurmur', oidcClientSecret: 's', oidcLabel: 'Example' }
  assert.equal((await f.admin.post('/admin/sign-in', { ...settings, signUp: 'yes', oidcOnly: 'yes' })).status, 400)
  assert.match((await f.admin.post('/admin/sign-in', { ...settings, oidcIssuer: 'http://127.0.0.1:1' })).text, /No account service answers/)
  // The address is kept the way the service spells it.
  assert.equal((await f.admin.post('/admin/sign-in', { ...settings, oidcIssuer: `${service.issuer}/`, signUp: 'yes' })).status, 303)
  assert.match((await f.admin.get('/admin/sign-in')).text, new RegExp(`value="${service.issuer}"`))

  const ivy = { sub: '1', email: 'ivy@example.com', email_verified: true, preferred_username: 'i v y!' }
  const v = f.visitor()
  assert.equal((await service.signIn(v, { ...ivy, email_verified: false })).status, 400)
  assert.equal((await service.signIn(v, ivy, { next: '/s/general' })).location, '/join')
  assert.match((await v.get('/join')).text, /value="ivy"/)
  assert.equal((await v.post('/join', { username: 'ada' })).status, 400)
  assert.equal((await v.post('/join', { username: 'ivy' })).location, '/s/general')
  assert.equal((await service.signIn(f.visitor(), ivy)).location, '/')
  // A callback nobody started here is refused.
  assert.equal((await f.visitor().get('/auth/callback?code=c&state=x')).status, 404)

  // The same address isn't enough to get into an existing account.
  const ada = { sub: '2', email: 'ada@example.com', email_verified: true }
  assert.match((await service.signIn(f.visitor(), ada)).text, /already have an account/)
  assert.equal((await service.signIn(f.admin, ada, { link: 'yes' })).location, '/account')
  assert.equal((await service.signIn(f.visitor(), ada)).location, '/')
  assert.match((await service.signIn(f.admin, ivy, { link: 'yes' })).text, /connected to another member/)

  assert.equal((await f.admin.post('/admin/sign-in', { ...settings, oidcOnly: 'yes' })).status, 303)
  assert.equal((await f.visitor().signIn('ada')).status, 404)
  assert.equal((await f.visitor().get('/forgot')).status, 404)
})
