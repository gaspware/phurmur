import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { ORIGIN, PASSWORD, SETUP_CODE, testForum, type TestForum } from './helpers.ts'

let f: TestForum
let bo: Awaited<ReturnType<TestForum['member']>>
const fields = { code: SETUP_CODE, name: 'Test forum', username: 'ada', email: 'ada@example.com', password: PASSWORD }

before(async () => {
  f = await testForum({ setUp: false })
})
after(() => f.close())

test('a new forum only offers setup, and needs the code from the log', async () => {
  assert.equal((await f.admin.get('/')).location, '/setup')
  assert.equal((await f.admin.get('/healthz')).text, 'ok')
  const res = await f.admin.post('/setup', { ...fields, code: 'guess' })
  assert.equal(res.status, 400)
  assert.match(res.text, /setup code is wrong/)
})

test('setup works once, also when two people try together', async () => {
  const results = await Promise.all([f.admin.post('/setup', fields), f.visitor().post('/setup', fields)])
  assert.deepEqual(results.map((r) => r.status).sort(), [303, 404])
  assert.equal((await f.admin.get('/setup')).status, 404)
  await f.admin.signIn('ada')
  bo = await f.member('bo')
})

test('sign-in only sends people to this forum', async () => {
  for (const next of ['https://evil.test/', '//evil.test', '/\\evil.test', '/\t/evil.test', 'javascript:alert(1)']) {
    assert.equal((await bo.post('/sign-in', { name: 'bo', password: PASSWORD, next })).location, '/', next)
  }
  assert.equal((await bo.post('/sign-in', { name: 'BO@example.com', password: PASSWORD, next: '/s/general' })).location, '/s/general')
})

test('sign-out ends the session', async () => {
  const cy = await f.member('cy')
  assert.match((await cy.get('/')).text, /Sign out/)
  await cy.post('/sign-out')
  assert.doesNotMatch((await cy.get('/')).text, /Sign out/)
  assert.equal((await f.sql`SELECT 1 FROM sessions WHERE user_id = ${cy.id}`).length, 0)
})

test('too many wrong passwords are stopped per address', async () => {
  const guesser = f.visitor()
  const statuses = []
  for (let i = 0; i < 11; i++) statuses.push((await guesser.post('/sign-in', { name: 'ada', password: 'x' })).status)
  assert.deepEqual(statuses, [...Array(10).fill(401), 429])
})

test('forms sent from other sites are refused', async () => {
  assert.equal((await bo.post('/s/general/new', { title: 'x', body: 'x' }, { origin: 'https://evil.test' })).status, 403)
  assert.equal((await f.sql`SELECT 1 FROM topics`).length, 0)
})

test('visitors can read but not write', async () => {
  const visitor = f.visitor()
  assert.equal((await visitor.get('/s/general')).status, 200)
  assert.equal((await visitor.get('/s/general/new')).location, '/sign-in?next=%2Fs%2Fgeneral%2Fnew')
  assert.equal((await visitor.post('/s/general/new', { title: 'x', body: 'x' })).status, 403)
})

test('topics, replies and pages', async () => {
  const made = await f.admin.post('/s/general/new', { title: 'Blåbær & <b>is</b>', body: '**Hello** <script>alert(1)</script>' })
  assert.match(made.location!, /^\/t\/\d+\/blabaer-b-is-b$/)
  const path = made.location!
  const id = path.split('/')[2]!
  const first = await bo.get(path)
  assert.match(first.text, /<strong>Hello<\/strong> &lt;script&gt;/)
  assert.match(first.text, /Blåbær &amp; &lt;b&gt;is/)
  assert.equal((await bo.get(`/t/${id}`)).location, path)

  const replies = await Promise.all([1, 2, 3].map((n) => bo.post(`/t/${id}/reply`, { body: `Reply ${n}` })))
  assert.deepEqual(replies.map((r) => r.location!.split('#')[1]).sort(), ['post-2', 'post-3', 'post-4'])
  await f.sql`INSERT INTO posts (topic_id, number, body) SELECT ${id}, n, 'filler' FROM generate_series(5, 20) n`
  await f.sql`UPDATE topics SET reply_count = 19, last_number = 20 WHERE id = ${id}`
  assert.equal((await bo.post(`/t/${id}/reply`, { body: 'Twenty-first' })).location, `${path}?page=2#post-21`)
  assert.match((await bo.get(`${path}?page=2`)).text, /Twenty-first/)
  assert.doesNotMatch((await bo.get(path)).text, /Twenty-first/)
  assert.match((await bo.get(path)).text, /Deleted member/)
  for (const missing of [`${path}?page=3`, '/t/999', '/s/none', '/t/99999999999999999999', '/u/nobody']) {
    assert.equal((await bo.get(missing)).status, 404, missing)
  }
})

test('a refused reply keeps the text', async () => {
  const text = 'k'.repeat(20_001)
  const res = await bo.post('/t/1/reply', { body: text })
  assert.equal(res.status, 400)
  assert.ok(res.text.includes(text))
})

test('pages carry the security headers', async () => {
  const { headers } = await bo.get('/')
  assert.match(headers.get('content-security-policy')!, /default-src 'none'/)
  assert.equal(headers.get('cache-control'), 'private, no-store')
  assert.equal((await bo.post('/account/password', {}, { origin: ORIGIN })).status, 400)
})

// Last, because the server drops the connection after refusing the rest of the body.
test('oversized forms are refused', async () => {
  assert.equal((await bo.post('/search', { body: 'k'.repeat(300_000) })).status, 413)
  // These also take an image.
  assert.equal((await bo.post('/t/1/reply', { body: 'k'.repeat(300_000) })).status, 400)
})
