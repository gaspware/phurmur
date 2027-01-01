import { readdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { excerpt, renderMarkdown } from '../src/core/markdown.ts'
import { testForum, type TestForum } from './helpers.ts'

let f: TestForum
let bo: Awaited<ReturnType<TestForum['member']>>, mo: typeof bo
const idOf = async (slug: string) => (await f.sql<{ id: string }[]>`SELECT id FROM sections WHERE slug = ${slug}`)[0]!.id
const write = async (who: typeof bo | TestForum['admin'], section: string, title: string, body = 'Text') => (await who.post(`/s/${section}/new`, { title, body })).location!
before(async () => {
  f = await testForum()
  ;[bo, mo] = [await f.member('bo'), await f.member('mo', 'Moderators')]
  await f.admin.post('/admin/sections', { name: 'Boats', icon: '⛵', colour: 'blue', description: 'All kinds' })
  const parent = await idOf('boats')
  for (const name of ['Sails', 'Engines', 'Board']) await f.admin.post('/admin/sections', { name, parent })
  const groups = await f.sql<{ id: string }[]>`SELECT id FROM groups WHERE system <> 'admins'`
  await f.admin.post(`/admin/sections/${await idOf('board')}/permissions`, Object.fromEntries(groups.map((g) => [`${g.id}/section.view`, 'no'])))
})
after(() => f.close())
const look = (sections: string, topics: string) => f.admin.post('/admin/look', { accent: '#0b6b6b', sections, topics })

test('every list of sections shows what is inside, and nothing private', async () => {
  await write(bo, 'sails', 'Torn genoa')
  await write(f.admin, 'board', 'Secret budget')
  for (const [style, mark] of [['list', /<ul class="list sections">/], ['cards', /<ul class="section-cards">/], ['compact', /<ul class="list compact">/], ['grouped', /<div class="group-head"><h2><a href="\/s\/boats">/]] as const) {
    assert.equal((await look(style, 'list')).status, 303)
    for (const path of ['/', '/sections']) {
      const { text } = await bo.get(path)
      assert.match(text, mark)
      for (const slug of ['boats', 'sails', 'engines', 'general']) assert.ok(text.includes(`href="/s/${slug}"`), `${style} ${slug}`)
      assert.match(text, /⛵|group-head/)
      assert.doesNotMatch(text, /Secret budget|\/s\/board"/)
    }
    if (style !== 'compact') assert.match((await bo.get('/')).text, /Torn genoa<\/a> <span class="meta"><a class="author" href="\/u\/bo">/)
  }
  assert.match((await f.admin.get('/')).text, /Secret budget/)
  // A block can differ from the rest of the forum.
  await f.admin.post('/admin/layout/home', { layout: JSON.stringify({ main: [{ type: 'sections', variants: { list: 'cards' } }, { type: 'latest-topics', variants: { list: 'compact' } }] }) })
  const { text } = await bo.get('/')
  assert.match(text, /section-cards[\s\S]*list compact topics[\s\S]*class="where[^>]*>Sails/)
  await f.admin.post('/admin/layout/home/reset')
})

test('lists of topics', async () => {
  const picture = `/uploads/${'c'.repeat(32)}.png`
  const path = await write(bo, 'engines', 'Diesel stops', `It **runs** and then stops.\n\n> quoted\n\n![x](${picture})`)
  const id = path.split('/')[2]
  await mo.post(`/t/${id}/reply`, { body: 'Air in the line' })
  await f.admin.post(`/t/${id}/reply`, { body: 'Nonsense' })
  for (const style of ['list', 'cards', 'compact']) {
    await look('list', style)
    const { text } = await bo.get('/s/engines')
    assert.match(text, /Diesel stops/)
    assert.match(text, /2 replies/)
    if (style === 'cards') assert.match(text, new RegExp(`<img src="${picture}"[\\s\\S]*<p>It runs and then stops.</p>`))
    else assert.match(text, /href="\/u\/ada"/)
  }
  // Who wrote last is the last one people can see.
  const [last] = await f.sql<{ id: string }[]>`SELECT id FROM posts WHERE topic_id = ${id!} AND number = 3`
  await mo.post(`/posts/${last!.id}/moderate`, { action: 'hide' })
  const { text } = await bo.get('/s/engines')
  assert.match(text, /href="\/u\/mo"/)
  assert.doesNotMatch(text, /href="\/u\/ada"/)
  await look('list', 'list')
  assert.equal((await look('<b>', 'grouped')).status, 303)
  assert.match((await bo.get('/')).text, /list sections/)
})

test('sections: icon, colour and order', async () => {
  assert.match((await f.admin.post('/admin/sections', { name: 'X1', icon: 'abc' })).text, /one emoji or at most two letters/)
  assert.match((await f.admin.post('/admin/sections', { name: 'X1', icon: '⛵⛵' })).text, /one emoji/)
  assert.match((await f.admin.post('/admin/sections', { name: 'X1', colour: '"><b>' })).text, /colour from the list/)
  const order = async () => (await f.sql<{ slug: string }[]>`SELECT slug FROM sections WHERE parent_id = ${await idOf('boats')} ORDER BY position, id`).map((s) => s.slug)
  assert.deepEqual(await order(), ['sails', 'engines', 'board'])
  const move = async (slug: string, way: string) => f.admin.post(`/admin/sections/${await idOf(slug)}/order`, { way })
  await move('board', 'up')
  assert.deepEqual(await order(), ['sails', 'board', 'engines'])
  await move('sails', 'up')
  await move('sails', 'down')
  assert.deepEqual(await order(), ['board', 'sails', 'engines'])
  assert.equal((await bo.post(`/admin/sections/${await idOf('sails')}/order`, { way: 'up' })).status, 404)

  // Dragging puts a section anywhere, also into or out of another.
  const drag = async (slug: string, parent: string, before: string) => f.admin.post(`/admin/sections/${await idOf(slug)}/order`, { parent: parent && await idOf(parent), before: before && await idOf(before) })
  const mains = async () => (await f.sql<{ slug: string }[]>`SELECT slug FROM sections WHERE parent_id IS NULL ORDER BY position, id`).map((s) => s.slug)
  const before = await mains()
  assert.equal((await drag('engines', 'boats', 'board')).status, 303)
  assert.deepEqual(await order(), ['engines', 'board', 'sails'])
  await drag('engines', '', 'boats')
  assert.deepEqual(await order(), ['board', 'sails'])
  assert.deepEqual(await mains(), before.flatMap((s) => (s === 'boats' ? ['engines', s] : [s])))
  await drag('engines', 'boats', '')
  assert.deepEqual(await order(), ['board', 'sails', 'engines'])
  assert.deepEqual(await mains(), before)
  assert.match((await drag('boats', 'general', '')).text, /holds others/)
  assert.match((await drag('general', 'sails', '')).text, /can’t hold others/)
  assert.match((await drag('sails', 'sails', '')).text, /can’t hold others/)
  assert.match((await drag('sails', 'boats', 'general')).text, /have changed in the meantime/)
  assert.match((await f.admin.post(`/admin/sections/${await idOf('sails')}/order`, { parent: 'x', before: '' })).text, /can’t hold others/)
  assert.deepEqual(await order(), ['board', 'sails', 'engines'])
  const { text } = await bo.get('/sections')
  assert.ok(text.indexOf('General') < text.indexOf('Boats'))
})

test('a new topic starts from anywhere', async () => {
  assert.match((await f.visitor().get('/new')).location!, /^\/sign-in/)
  const { text } = await bo.get('/new')
  assert.match(text, /href="\/s\/sails\/new"/)
  assert.doesNotMatch(text, /\/s\/board/)
  assert.match((await bo.get('/s/sails')).text, /class="button start" href="\/s\/sails\/new"/)
})

test('what the visual editor asks for', async () => {
  const get = async (who: { get: typeof bo.get }, q: string) => JSON.parse((await who.get(`/members/suggest?q=${encodeURIComponent(q)}`)).text)
  assert.deepEqual(await get(bo, 'B'), [{ name: 'bo', avatar: null }])
  for (const q of ['%', '_', '', 'zz']) assert.deepEqual(await get(bo, q), [])
  assert.deepEqual(await get(f.visitor(), 'b'), [])

  const secret = (await write(f.admin, 'board', 'Budget', 'Ten coins')).split('/')[2]!
  const [post] = await f.sql<{ id: string }[]>`SELECT id FROM posts WHERE topic_id = ${secret}`
  assert.equal((await bo.get(`/posts/${post!.id}/quote`)).status, 404)
  assert.equal(JSON.parse((await f.admin.get(`/posts/${post!.id}/quote`)).text).markdown, `> [ada wrote:](/posts/${post!.id})\n>\n> Ten coins\n\n`)

  const css = await bo.get('/style.css')
  assert.equal(css.headers.get('content-encoding'), 'gzip')
  assert.match(css.text, /--ph-accent/)
  // The form works without scripts, so what they replace is there from the start.
  const form = (await bo.get('/s/sails/new')).text
  for (const part of [/<textarea[^>]*name="body"[^>]*required/, /value="preview"/, /value="draft"/, /value="image"/, /editor\.js/]) assert.match(form, part)
})

test('text from a post', () => {
  assert.equal(excerpt('# Hi\n\n> no\n\n@bo **says** `x`\nmore\n\n| a |\n| - |\n| b |\n\n```\ncode\n```', 100), 'Hi @bo says x more')
  assert.equal(excerpt('one two three', 9), 'one two…')
  const html = renderMarkdown('| a | b |\n| :-: | --: |\n| 1 | 2 |')
  assert.match(html, /<td class="align-center">1<\/td>\s*<td class="align-right">2/)
  assert.doesNotMatch(html, /style=/)
})

test('every script and style sheet in public/ can be fetched', async () => {
  // The visual editor is only there after a build.
  for (const name of (await readdir('public')).filter((x) => /\.(js|css)$/.test(x))) {
    assert.equal((await f.visitor().get(`/${name}`)).status, 200, name)
  }
})
