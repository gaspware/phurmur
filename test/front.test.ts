import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { testForum } from './helpers.ts'

let f: Awaited<ReturnType<typeof testForum>>
before(async () => void (f = await testForum()))
after(() => f.close())

const code = `export default (p) => {
  p.frontPage({ id: 'paper', name: 'The paper', description: 'Big letters', render: async ({ query, can, member }) => {
    if (query.fail) throw new Error('no ink')
    if (query.page === '9') return { redirect: '/' }
    if (query.empty) return null
    const [s] = await p.sections.list()
    return { title: query.titled && 'Today', body: p.html\`<p>Paper for \${member?.username ?? 'a visitor'}, page \${query.page ?? 1}, \${can('section.view', s.id) ? 'open' : 'shut'} \${'<i>'}</p>\` }
  } })
}`
const turn = (action: string, form = {}) => f.admin.post(`/admin/extensions/paper/${action}`, form)

test('the admin chooses the front page, and the forum moves', async () => {
  const visitor = f.visitor()
  assert.equal((await visitor.get('/forum')).location, '/')
  const zip = zipSync({ 'phurmur.json': strToU8(JSON.stringify({ id: 'paper', name: 'Paper', version: '1.0.0', api: 1, capabilities: ['pages'] })), 'index.js': strToU8(code) })
  await f.admin.upload('/admin/extensions/install', zip)
  await turn('on')
  assert.match((await f.admin.get('/admin/front')).text, /The paper[^]*Big letters/)
  // Only admins can look at it first.
  assert.match((await f.admin.get('/?front=paper%3Apaper')).text, /Paper for/)
  assert.doesNotMatch((await visitor.get('/?front=paper%3Apaper')).text, /Paper for/)
  assert.equal((await visitor.post('/admin/front', { front: 'paper:paper' })).status, 404)
  assert.equal((await f.admin.post('/admin/front', { front: 'paper:other' })).status, 400)
  assert.equal((await f.admin.post('/admin/front', { front: 'paper:paper' })).status, 303)

  const front = (await visitor.get('/?page=2')).text
  assert.match(front, /Paper for a visitor, page 2, open &lt;i&gt;/)
  assert.match(front, /<h1 class="unseen">Test forum<\/h1>/)
  assert.match(front, /<a href="\/forum">Forum<\/a>/)
  assert.match((await visitor.get('/?titled=1')).text, /<h1>Today<\/h1>/)
  assert.equal((await visitor.get('/?page=9')).location, '/')
  const forum = await visitor.get('/forum')
  assert.match(forum.text, /href="\/s\/general"/)
  assert.match(forum.text, /rel="canonical" href="[^"]+\/forum"/)
  assert.match((await visitor.get('/s/general')).text, /class="crumbs"[^]*?href="\/forum"/)
  assert.match((await visitor.get('/sitemap/places.xml')).text, /\/forum</)
  assert.deepEqual(f.errors, [])
})

test('the forum itself shows when the chosen one can’t', async () => {
  const shows = async (path: string) => {
    const page = await f.visitor().get(path)
    assert.equal(page.status, 200)
    assert.match(page.text, /href="\/s\/general"/)
  }
  await shows('/?empty=1')
  await shows('/?fail=1')
  assert.match(String(f.errors.splice(0)), /no ink/)
  await turn('off')
  await shows('/')
  await shows('/forum')
  assert.match((await f.admin.get('/admin/front')).text, /isn’t here right now/)
  await turn('on')
  assert.match((await f.visitor().get('/')).text, /Paper for/)
})

test('a page of the admin’s own as the front page', async () => {
  const layout = { main: [{ type: 'text', show: 'all', data: { text: 'Welcome aboard' }, variants: {}, slots: {} }] }
  await f.sql`INSERT INTO pages (slug, title, show_title, published, layout) VALUES ('hello', 'Hello', false, true, ${f.sql.json(layout)})`
  const [page] = await f.sql<{ id: string }[]>`SELECT id FROM pages WHERE slug = 'hello'`
  assert.equal((await f.admin.post('/admin/front', { front: `page:${page!.id}` })).status, 303)
  assert.match((await f.visitor().get('/')).text, /Welcome aboard/)
  await f.sql`UPDATE pages SET published = false`
  const text = (await f.visitor().get('/')).text
  assert.doesNotMatch(text, /Welcome aboard/)
  assert.match(text, /href="\/s\/general"/)
  await f.admin.post('/admin/front', { front: '' })
  assert.equal((await f.visitor().get('/forum')).location, '/')
  assert.deepEqual(f.errors, [])
})
