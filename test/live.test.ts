import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as createTcp, type AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { readMailbox } from '../src/core/pop3.ts'
import { lock, pass, push } from '../src/core/push.ts'
import { cutLine, ownWords, readReplyAddress, replyAddress } from '../src/members/mail-in.ts'
import { sendSummaries } from '../src/members/summary.ts'
import { ORIGIN, testForum, type TestForum } from './helpers.ts'

type Person = Awaited<ReturnType<TestForum['member']>>
let f: TestForum
let bo: Person, cy: Person, eli: Person
before(async () => {
  f = await testForum()
  ;[bo, cy, eli] = [await f.member('bo'), await f.member('cy'), await f.member('eli')]
  await f.forum.settings.save(f.sql, { smtpHost: 'mail.test', mailFrom: 'forum@forum.test' })
})
after(() => f.close())

const topic = async (who: Person, title: string, body = 'First words') => {
  const res = await who.post('/s/general/new', { title, tags: '', body })
  assert.equal(res.status, 303, res.text)
  return { path: res.location!, id: res.location!.split('/')[2]! }
}
const hide = (on: boolean) => f.sql`INSERT INTO permissions (group_id, section_id, permission, allowed) SELECT g.id, s.id, 'section.view', false FROM groups g, sections s WHERE ${on} AND g.system IN ('members', 'guests') AND s.slug = 'general'`
  .then(() => (on ? null : f.sql`DELETE FROM permissions WHERE permission = 'section.view' AND NOT allowed`)).then(() => f.forum.permissions.load(f.sql))

test('open pages hear about what is new, and only what they may know', async () => {
  const { id, path } = await topic(bo, 'Live one')
  const [visitor, member] = [await f.visitor().live(`?topic=${id}`), await bo.live(`?topic=${id}`)]
  assert.deepEqual(await visitor.next(), { last: 1 })
  assert.deepEqual(await member.next(), { messages: 0, notifications: 0, last: 1 })
  await cy.post(`/t/${id}/reply`, { body: 'Hello' })
  assert.deepEqual(await visitor.next(), { last: 2 })
  let now = await member.next()
  while (now!.notifications !== 1) now = await member.next()
  assert.deepEqual(now, { messages: 0, notifications: 1, last: 2 })
  // The page has what public/live.js looks for
  const page = (await bo.get(path)).text
  assert.match(page, new RegExp(`<div class="posts" data-live="topic=${id}"`))
  assert.match(page, /data-count="notifications"/)

  await cy.post('/messages/new', { to: 'bo', about: '', body: 'Psst' })
  assert.equal((await member.next())!.messages, 1)
  const [conversation] = await f.sql<{ id: string }[]>`SELECT id FROM conversations`
  const other = await f.member('di')
  const outside = await other.live(`?conversation=${conversation!.id}`)
  assert.equal((await outside.next())!.last, 0)
  assert.equal((await (await bo.live(`?conversation=${conversation!.id}`)).next())!.last, 1)
  // Nothing to hear
  assert.equal((await f.visitor().live()).status, 204)
  assert.equal((await f.visitor().live('?topic=999999')).status, 204)
  await hide(true)
  assert.equal((await bo.live(`?topic=${id}`)).status, 204)
  await hide(false)
  for (const x of [visitor, member, outside]) x.end()
  // A waiting reply isn't news
  await f.forum.settings.save(f.sql, { heldWords: ['rubbish'] })
  const again = await f.visitor().live(`?topic=${id}`)
  assert.equal((await again.next())!.last, 2)
  await cy.post(`/t/${id}/reply`, { body: 'rubbish' })
  await cy.post(`/t/${id}/reply`, { body: 'Good' })
  assert.equal((await again.next())!.last, 4)
  f.forum.live.close()
  assert.equal(await again.next(), null)
})

test('one person can’t keep endless pages open', async () => {
  const open = []
  for (let i = 0; i < 21; i++) open.push(await cy.live())
  assert.deepEqual([open[19]!.status, open[20]!.status], [200, 204])
  for (const x of open) x.end()
})

// Notifications in browsers

test('push messages are locked as RFC 8291 says', () => {
  const b = (text: string) => Buffer.from(text, 'base64url')
  const sealed = lock('When I grow up, I want to be a watermelon', {
    publicKey: b('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), secret: b('BTBZMqHH6r4Tts7J_aSIgg'),
  }, { key: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: b('DGv6ra1nlYgDCS1FRnbzlw') })
  assert.equal(sealed.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
})

/** A browser, and the service that takes messages for it. */
async function browser() {
  const own = createECDH('prime256v1')
  own.generateKeys()
  const secret = randomBytes(16)
  const got: { message: any; headers: Record<string, any> }[] = []
  let status = 201
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    const data = Buffer.concat(parts)
    const theirs = data.subarray(21, 86)
    const derive = (key: Buffer, salt: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync('sha256', key, salt, info, n))
    const ikm = derive(own.computeSecret(theirs), secret, Buffer.concat([Buffer.from('WebPush: info\0'), own.getPublicKey(), theirs]), 32)
    const open = createDecipheriv('aes-128-gcm', derive(ikm, data.subarray(0, 16), Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(ikm, data.subarray(0, 16), Buffer.from('Content-Encoding: nonce\0'), 12))
    open.setAuthTag(data.subarray(-16))
    const text = Buffer.concat([open.update(data.subarray(86, -16)), open.final()])
    got.push({ message: JSON.parse(text.subarray(0, -1).toString()), headers: req.headers })
    res.writeHead(status).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    got, answer: (n: number) => (status = n), close: () => server.close(),
    device: { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/send/1`, publicKey: own.getPublicKey(), secret },
  }
}

test('notifications reach browsers that aren’t open', async () => {
  const b = await browser()
  const { devices } = f.forum
  const fields = (endpoint: string) => ({ endpoint, publicKey: b.device.publicKey.toString('base64url'), secret: b.device.secret.toString('base64url') })
  assert.equal((await bo.post('/account/push', fields(b.device.endpoint))).status, 400, 'only https')
  assert.equal((await f.visitor().post('/account/push', fields('https://push.test/1'))).status, 401)
  await assert.rejects(push(b.device, {}, { origin: ORIGIN, keys: await devices.keys() }), 'never to the server’s own network')
  devices.allow = () => true
  // As when the browser turns it on, but on this machine
  await f.sql`INSERT INTO push_devices (user_id, session_hash, endpoint, public_key, secret) SELECT user_id, token_hash, ${b.device.endpoint}, ${b.device.publicKey}, ${b.device.secret} FROM sessions WHERE user_id = ${bo.id} LIMIT 1`
  assert.equal(JSON.parse((await bo.post('/account/push/known', { endpoint: b.device.endpoint })).text).known, true)
  assert.equal(JSON.parse((await cy.post('/account/push/known', { endpoint: b.device.endpoint })).text).known, false)
  const due = async () => {
    await f.sql`UPDATE jobs SET run_at = now() WHERE name IN ('push', 'message-push')`
    await f.forum.jobs.run()
    return b.got.splice(0).map((x) => x.message)
  }
  const { id } = await topic(bo, 'Pushy')
  await cy.post(`/t/${id}/reply`, { body: 'Hello' })
  await cy.post(`/t/${id}/reply`, { body: 'Again' })
  const [first, ...rest] = await due()
  assert.equal(rest.length, 0, 'one for each topic until it is read')
  assert.equal(first.title, '2 new replies in “Pushy”')
  assert.match(first.path, /^\/notifications\/\d+$/)
  await cy.post('/messages/new', { to: 'bo', about: 'Secret plan', body: 'Meet at noon' })
  const [message] = await due()
  assert.equal(message.title, 'cy sent you a private message')
  assert.doesNotMatch(JSON.stringify(message), /noon|plan/)
  // Nothing about what was seen in the meantime, or can't be seen any more
  await cy.post(`/t/${(await topic(bo, 'Seen')).id}/reply`, { body: 'Hello' })
  await bo.post('/notifications')
  assert.deepEqual(await due(), [])
  await cy.post(`/t/${(await topic(bo, 'Hidden')).id}/reply`, { body: 'Hello' })
  await hide(true)
  assert.deepEqual(await due(), [])
  await hide(false)
  // A browser that is gone is forgotten, and so is one that signs out
  b.answer(410)
  await devices.tell(bo.id, { title: 'x', path: '/' })
  assert.equal((await f.sql`SELECT 1 FROM push_devices`).length, 0)
  const di = f.visitor()
  await di.signIn('bo')
  assert.equal((await di.post('/account/push', fields('https://push.test/2'))).status, 200)
  await di.post('/sign-out')
  assert.equal((await f.sql`SELECT 1 FROM push_devices`).length, 0)
  f.errors.length = 0
  b.close()
})

test('a push service can check who sends', async () => {
  const keys = await f.forum.devices.keys()
  const text = pass('https://push.test/a/b', ORIGIN, keys)
  const [, head, body, signature, key] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(text)!
  const pub = Buffer.from(key!, 'base64url')
  const checked = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } })
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key: checked, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url')))
  const claims = JSON.parse(Buffer.from(body!, 'base64url').toString())
  assert.equal(claims.aud, 'https://push.test')
  assert.equal(claims.sub, ORIGIN)
  assert.equal(JSON.stringify(await f.sql`SELECT value FROM settings WHERE key = 'pushKeys'`).includes(keys.private), false)
})

test('the home screen', async () => {
  assert.equal(JSON.parse((await f.visitor().get('/manifest.webmanifest')).text).name, 'Test forum')
  assert.equal((await f.visitor().get('/icon')).headers.get('content-type'), 'image/png')
  assert.match((await f.visitor().get('/sw.js')).headers.get('content-type')!, /javascript/)
})

// Email

test('a summary of what someone hasn’t read', async () => {
  const fay = await f.member('fay')
  await fay.post('/account/preferences', { summary: 'daily' })
  const { id } = await topic(bo, 'Busy topic')
  for (const body of ['One', 'Two']) await eli.post(`/t/${id}/reply`, { body })
  const read = await topic(bo, 'Read already')
  await fay.get(read.path)
  const mails = async () => (await f.outbox()).filter((x) => x.to === 'fay@example.com')
  await sendSummaries(f.forum)
  assert.equal((await mails()).length, 0, 'not before a day has passed')
  const dayAgo = () => f.sql`UPDATE users SET summary_at = now() - interval '24 hours' WHERE id = ${fay.id}`
  await dayAgo()
  await hide(true)
  await sendSummaries(f.forum)
  assert.equal((await mails()).length, 0, 'nothing they may see')
  await hide(false)
  await dayAgo()
  await sendSummaries(f.forum)
  await sendSummaries(f.forum)
  const [mail, ...more] = await mails()
  assert.equal(more.length, 0)
  assert.match(mail!.text, /Busy topic\nGeneral · New topic, 2 new replies\nFirst words\nhttp/)
  assert.doesNotMatch(mail!.text, /Read already/)
  const stop = new URL(mail!.unsubscribe!).pathname
  assert.match((await f.visitor().get(stop)).text, /Stop the summaries/)
  await f.visitor().post(stop)
  const [row] = await f.sql`SELECT summary, email_about FROM users WHERE id = ${fay.id}`
  assert.deepEqual({ ...row }, { summary: 'none', email_about: 'all' })
})

test('what someone wrote above the email they answer', () => {
  const line = cutLine()
  const same = (text: string, want: string) => assert.equal(ownWords(text), want)
  same(`Yes!\n\nOn Fri, 1 Jan 2027 at 13:00, Forum <reply@x.test> wrote:\n> ${line}\n>\n> bo replied`, 'Yes!')
  same(`Ja\r\n\r\nDen fre. 1. jan. 2027 kl. 13:00 skrev Forum <\r\nreply@x.test>:\r\n\r\n> ${line}\r\n> x`, 'Ja')
  same(`Hi\n\nTwo lines\n\n-- \nBo\n+47 123`, 'Hi\n\nTwo lines')
  same(`Sure\n\n________________________________\nFrom: Forum <a@b.test>\nSent: Friday\nTo: Bo\nSubject: Re: x\n\n${line}\nbo replied`, 'Sure')
  same('> You said this\nI don’t agree:\n\n- one\n- two', '> You said this\nI don’t agree:\n\n- one\n- two')
  same(`${line}\nx`, '')
})

test('answering by email', async () => {
  const { forum } = f
  const { id, path } = await topic(bo, 'By email')
  assert.equal(replyAddress(forum, bo.id, id), undefined)
  await forum.settings.save(f.sql, { inHost: '127.0.0.1', inPort: 1, inUser: 'reply', inPassword: 'pw', inAddress: 'reply@forum.test' })
  await eli.post(`/t/${id}/reply`, { body: 'What do you think?' })
  await f.sql`UPDATE jobs SET run_at = now() WHERE name = 'notices'`
  await f.sql`UPDATE jobs SET run_at = now() + interval '1 hour' WHERE name = 'mail'`
  const [{ ids }] = (await f.sql<{ data: { ids: string[] } }[]>`SELECT data FROM jobs WHERE name = 'notices' ORDER BY id DESC LIMIT 1`).map((x) => x.data) as [{ ids: string[] }]
  await forum.notices.mail({ ids })
  const mail = (await f.outbox()).findLast((x) => x.to === 'bo@example.com')!
  assert.ok(mail.text.startsWith(cutLine()))
  const to = mail.replyTo!
  assert.ok(to.split('@')[0]!.length <= 64)
  assert.deepEqual(readReplyAddress(forum, to.toUpperCase()), { userId: bo.id, topicId: id })
  for (const bad of [to.replace(/.@/, (x) => (x[0] === 'a' ? 'b@' : 'a@')), to.replace(`+${bo.id}-`, `+${cy.id}-`), to.replace(`-${id}-`, '-1-'), 'reply@forum.test']) assert.equal(readReplyAddress(forum, bad), null, bad)

  const raw = (text: string, { from = 'bo@example.com', address = to, messageId = randomBytes(6).toString('hex'), more = '' } = {}) =>
    Buffer.from(`From: Bo <${from}>\r\nTo: <${address}>\r\nSubject: Re: x\r\nMessage-ID: <${messageId}@x>\r\n${more}Content-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n`)
  const posts = async () => (await f.sql<{ body: string }[]>`SELECT body FROM posts WHERE topic_id = ${id} ORDER BY id`).map((x) => x.body)
  const before = (await posts()).length
  await forum.mailIn.receive(raw('Good idea, **ada**', { messageId: 'a' }))
  await forum.mailIn.receive(raw('Good idea, **ada**', { messageId: 'a' }))
  assert.deepEqual((await posts()).slice(before), ['Good idea, **ada**'], 'once')
  assert.match((await cy.get(path)).text, /Good idea, <strong>ada<\/strong>/)
  // Not from anyone else, and not from a program
  const sent = (await f.outbox()).length
  await forum.mailIn.receive(raw('Hi', { from: 'cy@example.com' }))
  await forum.mailIn.receive(raw('Hi', { address: 'reply@forum.test' }))
  await forum.mailIn.receive(raw('I am away', { more: 'Auto-Submitted: auto-replied\r\n' }))
  await forum.mailIn.receive(Buffer.from('not an email'))
  assert.equal((await posts()).length, before + 1)
  assert.equal((await f.outbox()).length, sent)
  // HTML only, and the limits of the page
  await forum.mailIn.receive(Buffer.from(raw('<p>Fish &amp; chips</p><blockquote>old</blockquote>').toString().replace('text/plain', 'text/html')))
  assert.equal((await posts()).at(-1), 'Fish & chips')
  await f.sql`UPDATE topics SET locked = true WHERE id = ${id}`
  await forum.mailIn.receive(raw('Late'))
  assert.match((await f.outbox()).at(-1)!.text, /locked/)
  await f.sql`UPDATE topics SET locked = false WHERE id = ${id}`
  await f.sql`UPDATE users SET suspended_until = now() + interval '1 day' WHERE id = ${bo.id}`
  await forum.mailIn.receive(raw('Let me in'))
  assert.match((await f.outbox()).at(-1)!.text, /can’t write/)
  await f.sql`UPDATE users SET suspended_until = NULL WHERE id = ${bo.id}`
  assert.equal((await posts()).length, before + 2)
  await forum.settings.save(f.sql, { inHost: '' })
})

test('reading a mailbox', async () => {
  const box = ['Subject: a\r\n\r\nOne\r\n..dot', 'Subject: b\r\n\r\nTwo']
  const seen: string[] = []
  const server = createTcp((socket) => {
    const gone = new Set<number>()
    socket.write('+OK hi\r\n')
    socket.on('error', () => {})
    socket.on('data', (data) => {
      const line = data.toString().trim()
      seen.push(line)
      const [command, n] = line.split(' ')
      const at = Number(n) - 1
      if (command === 'PASS' && n !== 'pw') return socket.write('-ERR no\r\n')
      if (command === 'STAT') return socket.write(`+OK ${box.length} 99\r\n`)
      if (command === 'LIST') return socket.write(`+OK ${n} 20\r\n`)
      if (command === 'RETR') return socket.write(`+OK\r\n${box[at]}\r\n.\r\n`)
      if (command === 'DELE') gone.add(at)
      socket.write('+OK\r\n')
      if (command === 'QUIT') for (const i of [...gone].sort((a, b) => b - a)) box.splice(i, 1)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const at = { host: '127.0.0.1', port, user: 'reply', password: 'pw' }
  // The admin page looks first, and leaves everything there
  const form = { inHost: '127.0.0.1', inPort: String(port), inUser: 'reply', inAddress: 'reply@forum.test' }
  assert.match((await f.admin.post('/admin/mail/in', { ...form, inPassword: 'no' })).text, /refused the username or password/)
  assert.match((await f.admin.post('/admin/mail/in', { ...form, inAddress: 'forum@forum.test' })).text, /mailbox of its own/)
  assert.equal((await f.admin.post('/admin/mail/in', { ...form, inPassword: 'pw' })).status, 303)
  assert.equal(box.length, 2)
  await assert.rejects(readMailbox(at, async () => { throw new Error('database away') }))
  assert.equal(box.length, 2, 'still there when it went wrong')
  const got: string[] = []
  assert.equal(await readMailbox(at, async (raw) => void got.push(raw.toString())), 2)
  assert.deepEqual(got, ['Subject: a\r\n\r\nOne\r\n.dot', 'Subject: b\r\n\r\nTwo'])
  assert.equal(box.length, 0)
  server.close()
})
