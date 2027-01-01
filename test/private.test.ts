import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { after, before, test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { codeAt, matchCode, stepAt } from '../src/core/totp.ts'
import { ORIGIN, PASSWORD, testForum, type TestForum } from './helpers.ts'

type Person = Awaited<ReturnType<TestForum['member']>>
type Visitor = ReturnType<TestForum['visitor']>
let f: TestForum
let bo: Person, cy: Person, di: Person, mo: Person
before(async () => {
  f = await testForum()
  ;[bo, cy, di, mo] = [await f.member('bo'), await f.member('cy'), await f.member('di'), await f.member('mo', 'Moderators')]
  await f.forum.settings.save(f.sql, { smtpHost: 'mail.test', mailFrom: 'forum@forum.test' })
})
after(() => f.close())

const start = async (who: Person, to: string, body = 'Hello there', about = '') => {
  const res = await who.post('/messages/new', { to, about, body })
  assert.equal(res.status, 303, res.text)
  return res.location!
}

test('only the people in a conversation can read it', async () => {
  const path = await start(bo, '@cy', 'The **secret** plan')
  const id = path.split('/')[2]!
  assert.match((await cy.get(path)).text, /<strong>secret<\/strong>/)
  const [message] = await f.sql`SELECT id FROM messages WHERE conversation_id = ${id}`
  for (const who of [di, mo, f.admin, f.visitor()]) {
    for (const p of [path, `/messages/report/${message!.id}`]) assert.ok([404, 302].includes((await who.get(p)).status))
    assert.equal((await who.post(path, { body: 'Let me in' })).status, 404)
    assert.equal((await who.post(`${path}/leave`, { sure: 'yes' })).status, 404)
    assert.equal((await who.post(`/messages/report/${message!.id}`, { reason: 'x' })).status, 404)
    assert.doesNotMatch((await who.get('/search?q=secret')).text, /plan/)
  }
  assert.equal((await f.sql`SELECT 1 FROM messages WHERE conversation_id = ${id}`).length, 1)
})

test('messages are new until they are read, and an email doesn’t say what is in them', async () => {
  const path = await start(bo, 'cy, di', 'Meet at **noon**', 'Lunch')
  assert.match((await cy.get('/')).text, /Messages \(1\)/)
  assert.doesNotMatch((await bo.get('/')).text, /Messages \(\d/)
  assert.match((await cy.get('/messages')).text, /Lunch<\/a> <span class="tag new">[^]*With bo, di/)
  await bo.post(path, { body: 'Or at one' })
  const jobs = await f.sql<{ data: any }[]>`SELECT data FROM jobs WHERE name = 'message-mail' AND data->>'conversationId' = ${path.split('/')[2]!}`
  assert.equal(jobs.length, 2, 'one for each, not for each message')
  await cy.get(path)
  assert.doesNotMatch((await cy.get('/')).text, /Messages \(\d/)
  for (const { data } of jobs) await f.forum.notices.mailMessage(data)
  const mail = (await f.outbox()).filter((x) => /private message/.test(x.subject))
  assert.deepEqual(mail.map((x) => x.to), ['di@example.com'])
  assert.doesNotMatch(mail[0]!.text, /noon|Lunch/)
  assert.match(mail[0]!.text, new RegExp(`${ORIGIN}${path}`))
})

test('who can write to whom', async () => {
  const problem = async (who: Person, fields: Record<string, string>) => (await who.post('/messages/new', { about: '', body: 'x', ...fields })).text.match(/role="alert">(.*?)</)?.[1]
  assert.match((await problem(bo, { to: 'nobody-here' }))!, /no member called nobody-here/)
  assert.match((await problem(bo, { to: 'bo' }))!, /yourself/)
  assert.match((await problem(bo, { to: '' }))!, /to whom/)
  const old = await start(bo, 'cy')
  await cy.post('/account/preferences', { messagesFrom: 'staff', emailAbout: 'all' })
  assert.match((await problem(bo, { to: 'cy' }))!, /can’t start a conversation with cy/)
  await start(mo, 'cy', 'A word from the moderators')
  await cy.post('/account/preferences', { messagesFrom: 'all', emailAbout: 'all' })
  // Someone who ignores you doesn't hear from you, also not in an old conversation
  await cy.post('/u/bo/ignore', { ignore: 'yes' })
  assert.match((await problem(bo, { to: 'cy' }))!, /can’t start/)
  assert.match((await bo.post(old, { body: 'Still there?' })).text, /can’t write to cy any more/)
  await cy.post('/u/bo/ignore', { ignore: 'no' })
  // Limits for those who just joined
  const eve = await f.member('eve')
  assert.match((await problem(eve, { to: 'bo', body: 'https://a.test https://b.test' }))!, /this many links/)
  for (const to of ['bo', 'cy', 'di']) await start(eve, to)
  assert.match((await problem(eve, { to: 'mo' }))!, /3 conversations a day/)
  // Without the permission
  const members = (await f.sql`SELECT id FROM groups WHERE system = 'members'`)[0]!.id
  await f.admin.post('/admin/groups/permissions', { [`${members}/message.send`]: 'no' })
  assert.equal((await bo.post('/messages/new', { to: 'cy', body: 'x' })).status, 403)
  assert.equal((await bo.post(old, { body: 'x' })).status, 403)
  await f.admin.post('/admin/groups/permissions', { [`${members}/message.send`]: '' })
})

test('a reported message reaches the moderators, and nothing else does', async () => {
  const path = await start(di, 'cy', 'Harmless start')
  await di.post(path, { body: 'Nasty words' })
  const [bad] = await f.sql`SELECT id FROM messages WHERE body = 'Nasty words'`
  assert.equal((await di.get(`/messages/report/${bad!.id}`)).status, 404, 'not your own')
  assert.equal((await cy.post(`/messages/report/${bad!.id}`, { reason: 'Rude' })).status, 200)
  const page = (await mo.get('/moderation/reports')).text
  assert.match(page, /Reports \(1\)[^]*Rude[^]*Nasty words/)
  assert.doesNotMatch(page, /Harmless/)
  assert.equal((await bo.post(`/messages/report/${bad!.id}/close`)).status, 404)
  await mo.post(`/messages/report/${bad!.id}/close`)
  assert.match((await mo.get('/moderation/reports')).text, /no open reports/)
  assert.match((await mo.get('/moderation/log')).text, /closed a report about a private message from/)
})

test('leaving, and a deleted account', async () => {
  const path = await start(cy, 'di', 'Two of us')
  const id = path.split('/')[2]!
  assert.match((await cy.post(`${path}/leave`)).text, /come back/)
  await cy.post(`${path}/leave`, { sure: 'yes' })
  assert.equal((await cy.get(path)).status, 404)
  assert.match((await di.get(path)).text, /Two of us/)
  assert.doesNotMatch((await di.get(path)).text, /id="reply"/)
  await di.post(`${path}/leave`, { sure: 'yes' })
  assert.equal((await f.sql`SELECT 1 FROM conversations WHERE id = ${id}`).length, 0)
  const gus = await f.member('gus')
  const kept = await start(gus, 'di', 'Written by gus')
  const { deleteMember } = await import('../src/members/data.ts')
  const { findMember } = await import('../src/members/queries.ts')
  await deleteMember(f.forum, (await findMember(f.sql, { id: gus.id }))!, { posts: true })
  const left = await di.get(kept)
  assert.equal(left.status, 200)
  assert.doesNotMatch(left.text, /Written by gus/)
})

test('files in a message are kept, and your messages are in your own data', async () => {
  const page = await cy.upload('/messages/new', Buffer.from('%PDF'), 'a.pdf', 'file', { to: 'di', body: 'Look:', action: 'file' })
  const [, markdown, file] = /(\[a\.pdf \(1 kB\)\]\((\/uploads\/[^)]+)\))/.exec(page.text)!
  await start(cy, 'di', `For di only: ${markdown}`)
  await f.sql`UPDATE uploads SET created_at = now() - interval '30 days'`
  await f.forum.uploads.cleanUp()
  assert.equal((await di.get(file!)).status, 200)
  const { exportMember } = await import('../src/members/data.ts')
  const { findMember } = await import('../src/members/queries.ts')
  const data = async (who: Person) => {
    const zip = unzipSync(new Uint8Array(await new Response(await exportMember(f.forum, (await findMember(f.sql, { id: who.id }))!)).arrayBuffer()))
    return Object.entries(zip).filter(([name]) => name.endsWith('.json')).map(([, x]) => strFromU8(x)).join('\n')
  }
  assert.match(await data(cy), /For di only/)
  assert.doesNotMatch(await data(di), /For di only/, 'what others wrote is theirs')
  assert.doesNotMatch(await data(bo), /For di only/)
})

// Two-step sign-in

test('codes from an app follow RFC 6238', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  for (const [at, code] of [[59, '287082'], [1111111109, '081804'], [20000000000, '353130']] as const) assert.equal(codeAt(secret, stepAt(at * 1000)), code)
  assert.equal(matchCode(secret, '287082', 59_000), 1)
  assert.equal(matchCode(secret, '287082', 89_000), 1)
  assert.equal(matchCode(secret, '287082', 120_000), null)
  assert.equal(matchCode(secret, '28708', 59_000), null)
})

const signIn = async (who: Visitor, name: string) => who.post('/sign-in', { name, password: PASSWORD, next: '/unread' })
const isIn = async (who: Visitor) => (await who.get('/account')).status === 200

test('an app with codes, and recovery codes', async () => {
  const hal = await f.member('hal')
  // A session that isn't fresh has to show who it is first
  await f.sql`UPDATE sessions SET proved_at = now() - interval '1 hour' WHERE user_id = ${hal.id}`
  assert.equal((await hal.get('/account/two-step/app')).location, '/account/prove')
  assert.equal((await hal.post('/account/prove', { password: 'wrong' })).status, 400)
  assert.equal((await hal.post('/account/prove', { password: PASSWORD })).status, 303)
  const page = (await hal.get('/account/two-step/app')).text
  const secret = /<code>([A-Z2-7 ]+)<\/code>/.exec(page)![1]!.replaceAll(' ', '')
  const key = /name="key" value="([^"]+)"/.exec(page)![1]!
  assert.ok(page.includes('<svg class="qr"'))
  assert.equal((await hal.post('/account/two-step/app', { key, code: '000000' })).status, 400)
  assert.equal((await bo.post('/account/two-step/app', { key, code: codeAt(secret, stepAt(Date.now())) })).text.includes('Recovery'), false, 'not with someone else’s key')
  const step = stepAt(Date.now())
  const done = await hal.post('/account/two-step/app', { key, code: codeAt(secret, step) })
  const codes = [...done.text.matchAll(/<li><code>([A-Z2-7-]+)<\/code>/g)].map((m) => m[1]!)
  assert.equal(codes.length, 10)
  const [stored] = await f.sql`SELECT totp_secret FROM users WHERE id = ${hal.id}`
  assert.ok(!String(stored!.totp_secret).includes(secret))
  assert.match((await f.outbox()).at(-1)!.subject, /protection of your account/)

  const phone = f.visitor()
  const first = await signIn(phone, 'hal')
  assert.equal(first.location, '/sign-in/second')
  assert.equal(await isIn(phone), false)
  assert.equal((await phone.post('/sign-in/second', { code: codeAt(secret, step) })).status, 401, 'a code works once')
  assert.equal(await isIn(phone), false)
  await f.sql`UPDATE users SET totp_step = 0 WHERE id = ${hal.id}`
  assert.equal((await phone.post('/sign-in/second', { code: codeAt(secret, stepAt(Date.now())) })).location, '/unread')
  assert.equal(await isIn(phone), true)
  // Recovery codes, once each
  const lost = f.visitor()
  await signIn(lost, 'hal')
  assert.equal((await lost.post('/sign-in/second', { code: codes[0]!.toLowerCase() })).status, 303)
  const again = f.visitor()
  await signIn(again, 'hal')
  assert.equal((await again.post('/sign-in/second', { code: codes[0]! })).status, 401)
  // Guessing stops
  for (let i = 0; i < 10; i++) await again.post('/sign-in/second', { code: '123456' })
  assert.equal((await again.post('/sign-in/second', { code: codes[1]! })).status, 429)
  // A new password by email doesn't go around it
  const { createToken } = await import('../src/members/queries.ts')
  const reset = await f.visitor().post(`/reset/${await createToken(f.sql, 'reset', 60, hal.id)}`, { password: PASSWORD })
  assert.equal(reset.location, '/sign-in/second')
  // The admin can help
  assert.match((await f.admin.get(`/admin/members/${hal.id}`)).text, /Turn it off/)
  await f.admin.post(`/admin/members/${hal.id}/two-step`)
  const back = f.visitor()
  assert.equal((await signIn(back, 'hal')).location, '/unread')
  assert.equal((await f.sql`SELECT 1 FROM recovery_codes WHERE user_id = ${hal.id}`).length, 0)
  assert.match((await mo.get('/moderation/log')).text, /turned off two-step sign-in for/)
})

/** A passkey made of software, as a browser would answer for it. */
function softKey(kind: 'ec' | 'ed25519' = 'ec') {
  const { publicKey, privateKey } = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('ed25519')
  const id = randomBytes(32)
  let counter = 0
  const sha = (x: string | Buffer) => createHash('sha256').update(x).digest()
  const data = (flags: number, site = 'forum.test') => {
    const count = Buffer.alloc(4)
    count.writeUInt32BE(counter)
    return Buffer.concat([sha(site), Buffer.from([flags]), count])
  }
  const client = (type: string, challenge: string, origin: string) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
  const text = (x: Buffer) => x.toString('base64url')
  return {
    id: text(id),
    count: (n: number) => (counter = n),
    create: (challenge: string, origin = ORIGIN) => ({
      client: text(client('webauthn.create', challenge, origin)), authenticator: text(Buffer.concat([data(0x45), Buffer.alloc(16), Buffer.from([0, 32]), id, Buffer.from([0xa0])])),
      publicKey: text(publicKey.export({ type: 'spki', format: 'der' })),
    }),
    get: (challenge: string, { origin = ORIGIN, flags = 5, site = 'forum.test', key = privateKey as KeyObject } = {}) => {
      const [c, a] = [client('webauthn.get', challenge, origin), data(flags, site)]
      return { id: text(id), client: text(c), authenticator: text(a), signature: text(sign(kind === 'ec' ? 'sha256' : null, Buffer.concat([a, sha(c)]), key)) }
    },
  }
}
const ask = async (who: Visitor, what: string, more: Record<string, string> = {}) => JSON.parse((await who.post('/passkeys/ask', { what, ...more })).text)
const answer = async (who: Visitor, fields: Record<string, string>) => JSON.parse((await who.post('/passkeys/answer', fields)).text) as { next?: string; problem?: string }

test('passkeys', async () => {
  const ivy = await f.member('ivy')
  const key = softKey()
  const other = softKey('ed25519')
  assert.ok((await answer(ivy, { name: 'x', ...key.create((await ask(ivy, 'add')).create.challenge, 'https://evil.test') })).problem)
  const question = (await ask(ivy, 'add')).create
  assert.equal(question.rp.id, 'forum.test')
  assert.ok((await answer(bo, { name: 'x', ...key.create(question.challenge) })).problem, 'asked by someone else')
  for (const k of [key, other]) assert.equal((await answer(ivy, { name: 'My phone', ...k.create((await ask(ivy, 'add')).create.challenge) })).next, '/account/two-step?saved')
  assert.match((await ivy.get('/account/two-step')).text, /no recovery codes[^]*My phone/)

  // Without a password
  for (const k of [key, other]) {
    const v = f.visitor()
    const { get } = await ask(v, 'sign-in', { next: '/unread' })
    assert.deepEqual(get.allow, [], 'says nothing about who has which keys')
    const signed = k.get(get.challenge)
    assert.equal((await answer(v, signed)).next, '/unread')
    assert.equal(await isIn(v), true)
    assert.ok((await answer(f.visitor(), signed)).problem, 'an answer works once')
  }
  // What must not work
  const wrong = softKey()
  const no = async (fields: (challenge: string) => Record<string, string>) => {
    const v = f.visitor()
    assert.ok((await answer(v, fields((await ask(v, 'sign-in')).get.challenge))).problem)
    assert.equal(await isIn(v), false)
  }
  await no((c) => key.get(c, { origin: 'https://evil.test' }))
  await no((c) => key.get(c, { site: 'evil.test' }))
  await no((c) => key.get(c, { flags: 1 }))
  await no((c) => key.get(c, { flags: 4 }))
  await no((c) => ({ ...wrong.get(c), id: key.id }))
  await no((c) => wrong.get(c))
  await no(() => key.get('made-up'))
  await no((c) => ({ ...key.get(c), client: 'e30' }))
  // A copy of a key that counts
  key.count(5)
  const v = f.visitor()
  assert.ok((await answer(v, key.get((await ask(v, 'sign-in')).get.challenge))).next)
  key.count(4)
  await no((c) => key.get(c))
  key.count(6)
  // As the second step, and only for who typed the password
  const second = f.visitor()
  assert.equal((await signIn(second, 'ivy')).location, '/sign-in/second')
  const { get } = await ask(second, 'second')
  assert.deepEqual(get.allow.sort(), [key.id, other.id].sort())
  assert.ok((await answer(f.visitor(), key.get(get.challenge, { flags: 1 }))).problem)
  assert.equal((await answer(second, key.get((await ask(second, 'second')).get.challenge, { flags: 1 }))).next, '/unread', 'touching it is enough after a password')
  assert.ok((await ask(f.visitor(), 'second')).problem)
  // Removing them turns it off
  for (const k of [key, other]) await ivy.post('/account/two-step/passkey-off', { id: k.id })
  assert.equal((await signIn(f.visitor(), 'ivy')).location, '/unread')
})

test('those who run the forum can be made to use it', async () => {
  await f.forum.settings.save(f.sql, { staffTwoStep: true })
  assert.equal((await mo.get('/moderation')).location, '/account/two-step?required')
  assert.equal((await mo.post('/messages/new', { to: 'bo', body: 'x' })).location, '/account/two-step?required')
  assert.equal((await mo.get('/account/two-step?required')).status, 200)
  assert.equal((await bo.get('/unread')).status, 200)
  assert.equal((await answer(mo, { name: 'Key', ...softKey().create((await ask(mo, 'add')).create.challenge) })).next, '/account/two-step?saved')
  assert.equal((await mo.get('/moderation')).status, 200)
  await f.forum.settings.save(f.sql, { staffTwoStep: false })
})

test('signing out everywhere else', async () => {
  const jo = await f.member('jo')
  const other = f.visitor()
  await signIn(other, 'jo')
  assert.match((await jo.get('/account/two-step')).text, /in 1 other place/)
  await jo.post('/account/two-step/sign-out-others')
  assert.equal(await isIn(other), false)
  assert.equal(await isIn(jo), true)
})
