import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { hashPassword } from '../src/auth.ts'
import { ORIGIN, PASSWORD, setupFields, testForum } from './helpers.ts'

let forum: Awaited<ReturnType<typeof testForum>>
let admin: ReturnType<typeof forum.visitor>
let member: ReturnType<typeof forum.visitor>

before(async () => {
  forum = await testForum()
  admin = forum.visitor()
  member = forum.visitor('192.0.2.2')
})
after(() => forum.close())

test('a new forum only offers setup', async () => {
  assert.equal((await admin.get('/')).location, '/setup')
  assert.equal((await admin.get('/healthz')).text, 'ok')
})

test('setup needs the code from the log', async () => {
  const res = await admin.post('/setup', { ...setupFields, code: 'guess' })
  assert.equal(res.status, 400)
  assert.match(res.text, /setup code is wrong/)
})

test('setup works once, also when two people try together', async () => {
  const other = forum.visitor('192.0.2.9')
  const results = await Promise.all([
    admin.post('/setup', setupFields),
    other.post('/setup', { ...setupFields, username: 'Eve', email: 'eve@example.com' }),
  ])
  assert.deepEqual(results.map((r) => r.status).sort(), [303, 404])
  assert.equal((await forum.sql`SELECT 1 FROM users WHERE role = 'admin'`).length, 1)
  assert.equal((await admin.get('/setup')).status, 404)
  // Whoever won, continue as Ada.
  await forum.sql`DELETE FROM sessions`
  await forum.sql`UPDATE users SET username = 'Ada', email = 'ada@example.com'`
  await forum.sql`INSERT INTO users (username, email, password_hash)
    VALUES ('Bo', 'bo@example.com', ${await hashPassword(PASSWORD)})`
})

test('sign-in, with name or email, and sign-out', async () => {
  assert.equal((await admin.post('/sign-in', { name: 'ada', password: 'wrong' })).status, 401)
  assert.equal((await admin.post('/sign-in', { name: 'nobody', password: PASSWORD })).status, 401)
  assert.equal((await admin.post('/sign-in', { name: 'ADA@example.com', password: PASSWORD })).status, 303)
  assert.match((await admin.get('/')).text, /Sign out/)
  await admin.post('/sign-out')
  assert.doesNotMatch((await admin.get('/')).text, /Sign out/)
  assert.equal((await forum.sql`SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.username = 'Ada'`).length, 0)
  await admin.post('/sign-in', { name: 'Ada', password: PASSWORD })
  await member.post('/sign-in', { name: 'Bo', password: PASSWORD })
})

test('sign-in only sends people to this forum', async () => {
  for (const next of ['https://evil.test/', '//evil.test', '/\\evil.test', '/\t/evil.test', 'javascript:alert(1)']) {
    const res = await member.post('/sign-in', { name: 'Bo', password: PASSWORD, next })
    assert.equal(res.location, '/', next)
  }
  assert.equal((await member.post('/sign-in', { name: 'Bo', password: PASSWORD, next: '/s/general' })).location, '/s/general')
})

test('too many wrong passwords are stopped per address', async () => {
  const guesser = forum.visitor('192.0.2.50')
  const statuses = []
  for (let i = 0; i < 11; i++) statuses.push((await guesser.post('/sign-in', { name: 'Ada', password: 'x' })).status)
  assert.deepEqual(statuses, [...Array(10).fill(401), 429])
})

test('forms sent from other sites are refused', async () => {
  const res = await admin.post('/s/general/new', { title: 'x', body: 'x' }, { origin: 'https://evil.test' })
  assert.equal(res.status, 403)
  assert.equal((await forum.sql`SELECT 1 FROM topics`).length, 0)
})

test('visitors can read but not write', async () => {
  const visitor = forum.visitor()
  assert.equal((await visitor.get('/s/general')).status, 200)
  assert.equal((await visitor.get('/s/general/new')).location, '/sign-in?next=%2Fs%2Fgeneral%2Fnew')
  assert.equal((await visitor.post('/s/general/new', { title: 'x', body: 'x' })).status, 403)
  assert.equal((await visitor.post('/t/1/reply', { body: 'x' })).status, 403)
})

test('topics, replies and pages', async () => {
  const made = await admin.post('/s/general/new', { title: 'Blåbær & <b>is</b>', body: '**Hello** <script>alert(1)</script>' })
  assert.match(made.location!, /^\/t\/\d+\/blabaer-b-is-b$/)
  const id = made.location!.split('/')[2]!
  const first = await member.get(made.location!)
  assert.match(first.text, /<strong>Hello<\/strong> &lt;script&gt;/)
  assert.match(first.text, /Blåbær &amp; &lt;b&gt;is/)
  assert.equal((await member.get(`/t/${id}`)).location, made.location)

  await forum.sql`INSERT INTO posts (topic_id, body) SELECT ${id}, 'filler' FROM generate_series(1, 19)`
  await forum.sql`UPDATE topics SET reply_count = 19 WHERE id = ${id}`
  const reply = await member.post(`/t/${id}/reply`, { body: 'Twenty-first' })
  assert.match(reply.location!, /\?page=2#post-\d+$/)
  assert.match((await member.get(`${made.location}?page=2`)).text, /Twenty-first/)
  assert.doesNotMatch((await member.get(made.location!)).text, /Twenty-first/)
  assert.match((await member.get(made.location!)).text, /Deleted member/)
  for (const path of [`${made.location}?page=3`, '/t/999', '/s/none', '/t/99999999999999999999']) {
    assert.equal((await member.get(path)).status, 404, path)
  }
})

test('a refused reply keeps the text', async () => {
  const id = (await forum.sql`SELECT id FROM topics`)[0]!.id
  const text = 'k'.repeat(20_001)
  const res = await member.post(`/t/${id}/reply`, { body: text })
  assert.equal(res.status, 400)
  assert.ok(res.text.includes(text))
})

test('only admins reach the admin pages', async () => {
  for (const path of ['/admin', '/admin/settings', '/admin/sections']) {
    assert.equal((await member.get(path)).status, 404, path)
    assert.equal((await member.post(path, { sectionName: 'Mine' })).status, 404, path)
  }
  assert.equal((await admin.get('/admin')).status, 200)
})

test('branding and sections', async () => {
  const good = { name: 'My <forum>', accent: '#FFEE00', headerLinks: 'Home | https://example.com/', footerLinks: 'Rules | /t/1' }
  assert.equal((await admin.post('/admin/settings', good)).status, 303)
  assert.match((await member.get('/')).text, /My &lt;forum&gt;/)
  assert.match((await member.get('/')).text, /<a href="https:\/\/example.com\/">Home<\/a>/)
  assert.match((await member.get('/brand.css')).text, /--accent:#ffee00;--on-accent:#000000/)
  for (const bad of [{ accent: 'red;}' }, { headerLinks: 'x | javascript:alert(1)' }, { footerLinks: 'x | //evil.test' }, { name: '' }]) {
    assert.equal((await admin.post('/admin/settings', { ...good, ...bad })).status, 400, JSON.stringify(bad))
  }
  assert.equal((await admin.post('/admin/sections', { sectionName: 'Help & ideas' })).status, 303)
  assert.equal((await admin.post('/admin/sections', { sectionName: 'Help ideas' })).status, 400)
  assert.equal((await member.get('/s/help-ideas')).status, 200)
})

test('pages carry the security headers', async () => {
  const { headers } = await member.get('/')
  assert.match(headers.get('content-security-policy')!, /default-src 'none'/)
  assert.equal(headers.get('cache-control'), 'private, no-store')
  assert.equal((await member.post('/sign-out', {}, { origin: ORIGIN })).status, 303)
})

// Last, because the server drops the connection after refusing the rest of the body.
test('oversized forms are refused', async () => {
  assert.equal((await member.post('/t/1/reply', { body: 'k'.repeat(300_000) })).status, 413)
})
