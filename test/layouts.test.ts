import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { testForum } from './helpers.ts'

let f: Awaited<ReturnType<typeof testForum>>
before(async () => void (f = await testForum()))
after(() => f.close())

const code = `export default (p) => {
  const { html } = p
  p.block({ slug: 'big', name: 'Big', schema: { fields: [{ name: 'many', label: 'Many', type: 'number', default: 2 }] }, render: ({ many }) => html\`<p>Big \${many}</p>\` })
  p.block({ slug: 'row', name: 'Row', render: (data, { blocks, query, page }) => html\`<p>Row after \${blocks.map((b) => b.slug + (b.data.many ?? '')).join()} on \${page} \${query.page ?? 1}</p>\` })
  p.layout({ id: 'front', name: 'The front', blocks: { left: [{ type: 'row' }], main: [{ type: 'big', data: { many: 5 } }], side: [{ type: 'text', data: { text: 'Hello from **the side**' } }] } })
  p.layout({ id: 'story', name: 'A story', blocks: { side: [{ type: 'big' }] }, example: () => '/sections' })
  p.frontPage({ id: 'paper', name: 'The paper', layout: 'front', render: () => ({ body: '' }) })
  p.route('GET', '', () => ({ title: 'All', body: html\`<p>List</p>\`, layout: 'story' }))
  let id
  p.sections.list().then((all) => (id = all[0].id))
  p.topicPage({ section: (s) => s === id, layout: 'story', words: { write: 'Write a story', publish: 'Publish' }, render: ({ topic, post, body, tools }) => {
    if (topic.title === 'Broken') throw new Error('no ink')
    return topic.title !== 'Plain' && html\`<h1>\${topic.title}!</h1><p>By \${post.author}</p><div class="story">\${body}</div>\${tools}\`
  } })
}`
const layout = (area: string, type: string, data = {}) => JSON.stringify({ [area]: [{ type, data }] })
const topicOf = async (title: string, body = 'Once **upon** a time') => (await f.admin.post('/s/general/new', { title, body })).location!

test('the admin arranges the page of an extension', async () => {
  const zip = zipSync({ 'phurmur.json': strToU8(JSON.stringify({ id: 'paper', name: 'Paper', version: '1.0.0', api: 1, capabilities: ['pages'] })), 'index.js': strToU8(code) })
  await f.admin.upload('/admin/extensions/install', zip)
  await f.admin.post('/admin/extensions/paper/on', {})
  await f.admin.post('/admin/front', { front: 'paper:paper' })
  const visitor = f.visitor()
  const start = (await visitor.get('/')).text
  assert.match(start, /class="with-side with-left"[^]*Big 5[^]*at-left[^]*Row after row,big5 on paper:front 1[^]*<strong>the side/)
  assert.match((await visitor.get('/?page=3')).text, /paper:front 3/)
  assert.match((await f.admin.get('/admin/front')).text, /href="\/admin\/layout\/paper:front"/)
  const editor = await f.admin.get('/admin/layout/paper:front')
  assert.match(editor.text, /Paper: A story/)
  assert.match(editor.text, /\/\?front=paper:paper/)

  assert.equal((await f.admin.post('/admin/layout/paper:front', { layout: layout('side', 'paper-big', { many: 9 }) })).status < 400, true)
  const changed = (await visitor.get('/')).text
  assert.match(changed, /Big 9/)
  assert.doesNotMatch(changed, /Row after|Big 5/)
  await f.admin.post('/admin/layout/paper:front/reset', {})
  assert.match((await visitor.get('/')).text, /Big 5/)
  assert.equal((await f.admin.get('/admin/layout/paper:none')).status, 404)
  assert.match((await visitor.get('/x/paper/')).text, /List[^]*<aside[^]*Big 2/)
  assert.deepEqual(f.errors, [])
})

test('an extension shows topics in its own way, with comments', async () => {
  const visitor = f.visitor()
  const path = await topicOf('Knots')
  const url = path.split('#')[0]!
  await f.admin.post(`/t/${url.split('/')[2]}/reply`, { body: 'Nice one' })
  const page = (await visitor.get(url)).text
  assert.match(page, /<article class="designed" id="post-1"><h1>Knots!<\/h1>[^]*<strong>upon<\/strong>[^]*Comments<\/h2>[^]*1 comment<[^]*id="post-2"[^]*Nice one/)
  assert.equal(page.match(/id="post-1"/g)!.length, 1)
  assert.match(page, /"@type":"Article"/)
  assert.match(page, /<aside[^]*Big 2/)
  assert.match((await f.admin.get(url)).text, /designed[^]*\/edit"[^]*Your comment[^]*Post comment/)
  // Moderators pick posts in the usual view.
  assert.doesNotMatch((await f.admin.get(`${url}?pick`)).text, /designed/)
  const form = (await f.admin.get('/s/general/new')).text
  assert.match(form, /<h1>Write a story<\/h1>[^]*Publish<\/button>/)
  assert.match((await f.admin.get('/s/general')).text, />Write a story</)

  assert.match((await visitor.get((await topicOf('Plain')).split('#')[0]!)).text, /<h1>Plain<\/h1>[^]*class="post" id="post-1"/)
  assert.deepEqual(f.errors, [])
  assert.match((await visitor.get((await topicOf('Broken')).split('#')[0]!)).text, /<h1>Broken<\/h1>[^]*class="post" id="post-1"/)
  assert.match(String(f.errors.splice(0)), /no ink/)
})

test('comments go on to more pages', async () => {
  const url = (await topicOf('Long')).split('#')[0]!
  const [{ id }] = await f.sql`SELECT id FROM topics WHERE title = 'Long'` as any
  for (let i = 0; i < 25; i++) await f.forum.createReply({ topicId: id, authorId: null as any, body: `Said ${i}`, hold: null as any })
  const second = (await f.visitor().get(`${url}?page=2`)).text
  assert.match(second, /<h1><a href="\/t\/[^"]+">Long<\/a><\/h1>/)
  assert.match(second, /25 comments/)
  assert.doesNotMatch(second, /designed/)
  assert.deepEqual(f.errors, [])
})
