import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { unzipSync } from 'fflate'
import { fetchPublic, isPublic } from '../src/core/fetch-public.ts'
import { excerpt, loneLinks, renderMarkdown } from '../src/core/markdown.ts'
import { kindOf } from '../src/core/images.ts'
import { withoutSpoilers } from '../src/core/spoiler.ts'
import { playerOf, readPage } from '../src/forum/previews.ts'
import { plain } from '../src/members/mail-in.ts'
import { readTags, tagSlug } from '../src/forum/tags.ts'
import { testForum, type TestForum } from './helpers.ts'

type Person = Awaited<ReturnType<TestForum['member']>>
let f: TestForum
let bo: Person, cy: Person, mo: Person
let staff: string
before(async () => {
  f = await testForum()
  ;[bo, cy, mo] = [await f.member('bo'), await f.member('cy'), await f.member('mo', 'Moderators')]
  await f.admin.post('/admin/sections', { name: 'Staff' })
  staff = (await f.sql`SELECT id FROM sections WHERE slug = 'staff'`)[0]!.id
  const groups = await f.sql<{ id: string }[]>`SELECT id FROM groups WHERE system IN ('guests', 'members', 'moderators')`
  await f.admin.post(`/admin/sections/${staff}/permissions`, Object.fromEntries(groups.map((g) => [`${g.id}/section.view`, 'no'])))
})
after(() => f.close())

const write = async (who: Person | TestForum['admin'], title: string, more: Record<string, string> = {}, section = 'general') => {
  const { location, text } = await who.post(`/s/${section}/new`, { title, body: 'Text', ...more })
  assert.ok(location, text)
  const id = location!.split('/')[2]!
  const [post] = await f.sql`SELECT id FROM posts WHERE topic_id = ${id} AND number = 1`
  return { path: location!, id, post: post!.id as string }
}
const tagsIn = (html: string) => [...html.matchAll(/<a href="\/tags\/([^"]+)" rel="tag">/g)].map((m) => decodeURIComponent(m[1]!))
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test('hidden text stays out of everything that can’t cover it', async () => {
  const source = 'It ends ||badly|| for:\n\n:::spoiler Who\nThe **butler**\n:::\n\nBye'
  assert.match(renderMarkdown(source), /<span class="spoiler"[^>]*>badly<\/span>[^]*<details class="spoiler"><summary>Who<\/summary>[^]*<strong>butler/)
  for (const text of [renderMarkdown(source, { hideSpoilers: true }), excerpt(source, 300), withoutSpoilers(source, '…')]) {
    assert.doesNotMatch(text, /badly|butler/)
    assert.match(text, /It ends/)
    assert.match(text, /Bye/)
  }
  // Without an end, everything after it is hidden.
  assert.doesNotMatch(withoutSpoilers(':::spoiler\nbutler', ''), /butler/)
  await write(bo, 'The ending', { body: source })
  const { text } = await cy.get('/search?q=ends')
  assert.match(text, /The ending/)
  assert.doesNotMatch(text, /badly|butler/)
  assert.doesNotMatch((await cy.get('/feed.xml')).text, /badly|butler/)
  assert.doesNotMatch((await cy.get('/search?q=butler')).text, /<mark>butler|badly/)
})

test('tags are read as people write them', () => {
  assert.deepEqual(readTags(' #Web design, web-design,, C++ , C#,Ærlig ').names, ['Web design', 'C++', 'C#', 'Ærlig'])
  assert.deepEqual(['C++', 'C#', 'Café', '日本', '!!'].map(tagSlug), ['c-plus-plus', 'c-sharp', 'cafe', '日本', ''])
  for (const text of ['a,b,c,d,e,f', '!!', 'x'.repeat(31)]) assert.ok(readTags(text).problem, text)
})

test('topics have tags, and tags don’t give away hidden sections', async () => {
  const a = await write(bo, 'About cats', { tags: 'Cats, Pets' })
  await write(f.admin, 'Secret cats', { tags: 'cats, Redundancies' }, 'staff')
  assert.deepEqual(tagsIn((await cy.get(a.path)).text), ['cats', 'pets'])
  assert.match((await cy.get('/s/general')).text, /rel="tag">Pets</)
  assert.match((await cy.get('/feed.xml')).text, /<category term="Cats"\/>/)
  // Members see one topic and no name of the other tag. Admins see both.
  const list = (await cy.get('/tags')).text
  assert.deepEqual(tagsIn(list), ['cats', 'pets'])
  assert.match(list, /Cats <span class="meta">1</)
  assert.equal((await cy.get('/tags/redundancies')).status, 404)
  assert.doesNotMatch((await cy.get('/tags/cats')).text, /Secret/)
  assert.match((await f.admin.get('/tags/cats')).text, /Secret cats[^]*About cats|About cats[^]*Secret cats/)
  assert.deepEqual(JSON.parse((await cy.get('/tags/suggest?q=re')).text), [])
  assert.deepEqual(JSON.parse((await cy.get('/tags/suggest?q=ca')).text), ['Cats'])
  // Changing them, with everything else as it was
  await bo.post(`/posts/${a.post}/edit`, { title: 'About cats', body: 'Text', tags: 'Pets, Dogs' })
  assert.deepEqual(tagsIn((await cy.get(a.path)).text), ['pets', 'dogs'])
  // A problem keeps what was written
  const bad = await bo.post('/s/general/new', { title: 'T', body: 'B', tags: 'a,b,c,d,e,f' })
  assert.equal(bad.status, 400)
  assert.match(bad.text, /value="a,b,c,d,e,f"/)
  // Drafts keep them
  await bo.post('/s/general/new', { title: 'Later', body: 'B', tags: 'Dogs', action: 'draft' })
  assert.match((await bo.get('/s/general/new')).text, /name="tags"[^>]*value="Dogs"|value="Dogs"[^>]*name="tags"/)
  // Only tags that exist, for who may not make new ones
  const members = (await f.sql`SELECT id FROM groups WHERE system = 'members'`)[0]!.id
  await f.admin.post('/admin/groups/permissions', { [`${members}/tag.create`]: 'no' })
  assert.match((await bo.post('/s/general/new', { title: 'T', body: 'B', tags: 'Dogs, Birds' })).text, /These don’t: Birds/)
  await write(bo, 'Dogs only', { tags: 'dogs' })
  await f.admin.post('/admin/groups/permissions', { [`${members}/tag.create`]: '' })
  // The admin renames, merges and removes
  const tag = async (slug: string) => (await f.sql`SELECT id FROM tags WHERE slug = ${slug}`)[0]?.id
  await f.admin.post(`/admin/tags/${await tag('dogs')}`, { name: 'pets' })
  assert.equal(await tag('dogs'), undefined)
  assert.match((await cy.get('/tags/pets')).text, /Dogs only/)
  await f.admin.post(`/admin/tags/${await tag('pets')}`, { name: 'Animals' })
  assert.equal((await cy.get('/tags/animals')).status, 200)
  await f.admin.post(`/admin/tags/${await tag('animals')}`, { action: 'remove', name: 'Animals' })
  assert.deepEqual(tagsIn((await cy.get(a.path)).text), [])
  assert.equal((await cy.get('/admin/tags')).status, 404)
})

test('saving posts', async () => {
  const a = await write(bo, 'Worth keeping')
  const secret = await write(f.admin, 'Not for cy', {}, 'staff')
  assert.equal((await cy.post(`/posts/${a.post}/save`, { save: 'yes' })).status, 303)
  assert.equal((await cy.post(`/posts/${secret.post}/save`, { save: 'yes' })).status, 404)
  assert.match((await cy.get('/saved')).text, /Worth keeping/)
  assert.doesNotMatch((await bo.get('/saved')).text, /Worth keeping/)
  assert.match((await cy.get(a.path)).text, /name="save" value="no" aria-pressed="true"/)
  // What is hidden later goes from the list too
  await mo.post(`/posts/${a.post}/moderate`, { action: 'hide' })
  assert.doesNotMatch((await cy.get('/saved')).text, /Worth keeping/)
  await mo.post(`/posts/${a.post}/moderate`, { action: 'show' })
  await cy.post(`/posts/${a.post}/save`, { save: 'no', back: 'saved' })
  assert.doesNotMatch((await cy.get('/saved')).text, /Worth keeping/)
  assert.equal((await f.visitor().get('/saved')).status, 302)
})

test('ignoring a member', async () => {
  const own = await write(cy, 'By cy')
  const theirs = await write(bo, 'Loud topic')
  assert.match((await cy.get('/u/bo')).text, />Ignore</)
  assert.equal((await cy.post('/u/bo/ignore', { ignore: 'yes' })).status, 303)
  for (const name of ['mo', 'ada']) assert.equal((await cy.post(`/u/${name}/ignore`, { ignore: 'yes' })).status, 403)
  assert.equal((await cy.post('/u/cy/ignore', { ignore: 'yes' })).status, 404)
  for (const path of ['/', '/s/general', '/unread', '/search?q=loud']) assert.doesNotMatch((await cy.get(path)).text, /Loud topic/, path)
  assert.match((await mo.get('/s/general')).text, /Loud topic/)
  // Reading it is still possible
  assert.equal((await cy.get(theirs.path)).status, 200)
  await bo.post(`/t/${own.id}/reply`, { body: 'Hey @cy, nonsense' })
  assert.match((await cy.get(own.path)).text, /<details class="ignored"><summary>You ignore bo[^]*nonsense/)
  assert.doesNotMatch((await bo.get(own.path)).text, /class="ignored"/)
  assert.doesNotMatch((await cy.get('/notifications')).text, /By cy/)
  assert.match((await cy.get('/account')).text, /Members you ignore[^]*>bo</)
  await cy.post('/u/bo/ignore', { ignore: 'no', back: 'account' })
  assert.match((await cy.get('/s/general')).text, /Loud topic/)
})

test('files other than images', async () => {
  const add = (data: Uint8Array, name: string) => bo.upload('/uploads', data, name)
  const { markdown } = JSON.parse((await add(Buffer.from('<script>alert(1)</script>'), 'my [log] "é".txt')).text)
  assert.match(markdown, /^\[my \\\[log\\\] é\.txt \(1 kB\)\]\(\/uploads\/[0-9a-f]{32}\.file\)$/)
  const file = /\/uploads\/[^)]+/.exec(markdown)![0]
  const got = await f.visitor().get(file)
  assert.equal(got.headers.get('content-type'), 'application/octet-stream')
  assert.equal(got.headers.get('content-disposition'), "attachment; filename*=UTF-8''my%20%5Blog%5D%20%C3%A9.txt")
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff')
  assert.match((await add(Buffer.from('x'), 'virus.exe')).text, /can’t be added/)
  assert.match((await add(Buffer.from('x'), 'page.html')).text, /can’t be added/)
  assert.match((await add(png, 'picture.png')).text, /!\[picture\.png\]|!\[picture\]/)
  // Without JavaScript, and kept while a post has it
  const place = await write(bo, 'With a file', { body: markdown })
  assert.match((await cy.get(place.path)).text, /<a href="\/uploads\/[0-9a-f]+\.file"[^>]*class="file"/)
  const page = await bo.upload(`/t/${place.id}/reply`, Buffer.from('%PDF'), 'a.pdf', 'file', { body: 'Look:', action: 'file' })
  assert.match(page.text, /Look:\n\n\[a\.pdf \(1 kB\)\]\(\/uploads\//)
  await f.sql`UPDATE uploads SET created_at = now() - interval '30 days'`
  await f.forum.uploads.cleanUp()
  assert.equal((await f.visitor().get(file)).status, 200)
  // The admin decides what and how large
  assert.equal((await f.admin.post('/admin/posts', { fileTypes: 'pdf; rm', fileMb: '1' })).status, 400)
  assert.equal((await f.admin.post('/admin/posts', { fileTypes: '.PDF zip', fileMb: '1' })).status, 303)
  assert.deepEqual(f.forum.settings.all.fileTypes, ['pdf', 'zip'])
  assert.match((await add(Buffer.alloc(1024 * 1024 + 1), 'big.zip')).text, /at most 1 MB/)
  await f.admin.post('/admin/posts', { fileTypes: '', fileMb: '1' })
  assert.doesNotMatch((await bo.get('/s/general/new')).text, /id="file"/)
  await f.forum.settings.save(f.sql, { fileTypes: ['txt'] })
  // Your own data has it, under its name, with what you saved and ignored
  const zip = await fetchZip(bo)
  assert.ok(Object.keys(zip).some((x) => /^files\/[0-9a-f]{8}-my \[log\] é\.txt$/.test(x)), Object.keys(zip).join())
  const data = JSON.parse(Buffer.from(zip['data.json']!).toString())
  assert.deepEqual([data.saved_posts, data.ignored_members], [[], []])
})
const fetchZip = async (who: Person) => {
  const { exportMember } = await import('../src/members/data.ts')
  const { findMember } = await import('../src/members/queries.ts')
  return unzipSync(new Uint8Array(await new Response(await exportMember(f.forum, (await findMember(f.sql, { id: who.id }))!)).arrayBuffer()))
}

test('only the open internet is read', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', '::ffff:10.0.0.1', '::ffff:7f00:1', 'fd00::1', 'fe80::1', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1', '2001::1']) assert.equal(isPublic(ip), false, ip)
  for (const ip of ['1.1.1.1', '93.184.215.14', '2606:4700::1111', '2a00:1450:400f::1']) assert.equal(isPublic(ip), true, ip)
  for (const url of ['http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://2130706433/', 'http://0x7f.1/', 'http://a:b@example.com/', 'http://example.com:5432/', 'file:///etc/passwd']) {
    await assert.rejects(fetchPublic(url, { max: 10, accept: '*/*' }), /internet|ordinary|ENOTFOUND|EAI_AGAIN/, url)
  }
})

test('what a page says about itself', () => {
  const page = (text: string, type = 'text/html') => readPage({ url: 'https://www.example.com/a/b', type, data: Buffer.from(text) })
  assert.deepEqual(page(`<title>No</title><!-- <meta property="og:title" content="Nor this"> -->
    <meta content='Tom &amp; Jerry&#39;s "best"' property="og:title"><meta name=description content="Cat > mouse"><meta property="og:image" content="../c.png">`),
  { title: 'Tom & Jerry\'s "best"', description: 'Cat > mouse', site: 'example.com', image: 'https://www.example.com/c.png' })
  assert.equal(page('<title> A\n  title </title>')?.title, 'A title')
  assert.equal(page('<p>Nothing'), null)
  assert.equal(page('<title>x', 'application/pdf'), null)
  assert.match(playerOf('https://youtu.be/dQw4w9WgXcQ?t=42')!.player, /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?autoplay=1&start=42$/)
  assert.match(playerOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ')!.site, /YouTube/)
  assert.match(playerOf('https://vimeo.com/76979871')!.player, /player\.vimeo\.com\/video\/76979871/)
  for (const url of ['https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ', 'https://youtu.be/"><script>', 'https://vimeo.com/about']) assert.equal(playerOf(url), null)
  assert.deepEqual(loneLinks('https://a.test/1\n\nsee https://a.test/2\n\n> https://a.test/3\n\n[x](https://a.test/4)\n\n<https://a.test/5>'), ['https://a.test/1', 'https://a.test/5'])
})

test('texts made to keep the forum busy', () => {
  // Each of these once took from seconds to hours, and everyone had to wait.
  const quick = (what: string, run: () => unknown) => {
    const start = performance.now()
    run()
    assert.ok(performance.now() - start < 1000, what)
  }
  for (const piece of ['<!--', '<script ', '<meta ', '<meta "', '<title', '<']) quick(piece, () => readPage({ url: 'https://a.test/', type: 'text/html', data: Buffer.from(piece.repeat(500_000 / piece.length)) }))
  quick('long name', () => readPage({ url: 'https://a.test/', type: 'text/html', data: Buffer.from(`<meta ${'a'.repeat(500_000)}>`) }))
  quick('comments before a picture', () => assert.equal(kindOf(Buffer.from('<!---->'.repeat(280))), null))
  quick('spoiler title', () => renderMarkdown(`:::spoiler ${' '.repeat(19_000)}\u2028`))
  quick('spoilers without an end', () => withoutSpoilers('||a '.repeat(5000), ''))
  for (const piece of ['::::note\n', '::::columns\n', '::::next\n', ':::spoiler\n::::wide\n', ':::::::::']) quick(`box ${piece}`, () => renderMarkdown(piece.repeat(50_000 / piece.length)))
  quick('a box of parts', () => renderMarkdown(`::::columns\n${'::::next\n'.repeat(5000)}`))
  for (const piece of ['<', '<style ', '<br ', '<blockquote>']) quick(`email ${piece}`, () => plain(piece.repeat(2_000_000 / piece.length)))
  assert.equal(plain('<head><title>x</title></head><p>Hi &amp; bye</p><STYLE>a</STYLE><blockquote>q<blockquote>r</blockquote></blockquote>z'), 'Hi & bye\n\nz')
  assert.equal(kindOf(Buffer.from('<?xml version="1.0"?>\n<!-- a --> <!-- b -->\n<svg xmlns="x">')), 'svg')
  assert.equal(readPage({ url: 'https://a.test/', type: 'text/html', data: Buffer.from('İİİ<script>"<title>no</title>"</script><title>Yes</title>') })?.title, 'Yes')
})

test('a link by itself becomes a card', async () => {
  let asked: string[] = []
  const site = createServer((req, res) => {
    asked.push(`${req.url} ${req.headers['user-agent']} ${req.headers.referer ?? ''}`)
    if (req.url === '/old') return void res.writeHead(302, { location: '/page' }).end()
    if (req.url === '/inside') return void res.writeHead(302, { location: 'http://10.0.0.1/' }).end()
    if (req.url === '/c.png') return void res.writeHead(200, { 'content-type': 'image/png' }).end(png)
    res.writeHead(200, { 'content-type': 'text/html' }).end('<meta property="og:title" content="<b>News</b>"><meta property="og:description" content="All of it"><meta property="og:image" content="/c.png">')
  })
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  const { previews, settings } = f.forum
  previews.allow = (ip) => ip === '127.0.0.1'
  await settings.save(f.sql, { linkPreviews: true })
  try {
    const body = `${base}/old\n\n${base}/inside\n\nhttp://forum.test/t/1`
    const place = await write(bo, 'A link', { body })
    const jobs = await f.sql<{ data: { url: string } }[]>`SELECT data FROM jobs WHERE name = 'link-preview'`
    assert.deepEqual(jobs.map((x) => x.data.url).sort(), [`${base}/inside`, `${base}/old`])
    for (const { data } of jobs) await previews.load(data)
    const { text } = await cy.get(place.path)
    assert.equal(text.match(/class="link-card"/g)?.length, 1)
    assert.match(text, /<img src="\/uploads\/[0-9a-f]{32}\.png"[^]*rel="nofollow ugc noopener">&lt;b&gt;News&lt;\/b&gt;<\/a>[^]*All of it/)
    assert.ok(asked.every((x) => !x.includes('forum.test')), asked.join())
    // Asked once, and the picture stays although no post has it
    asked = []
    await write(cy, 'The same link', { body: `${base}/old` })
    assert.equal((await f.sql`SELECT 1 FROM jobs WHERE name = 'link-preview'`).length, 2)
    await f.sql`UPDATE uploads SET created_at = now() - interval '30 days'`
    await f.forum.uploads.cleanUp()
    assert.match((await cy.get(place.path)).text, /class="link-card"/)
    const picture = /\/uploads\/[0-9a-f]{32}\.png/.exec((await cy.get(place.path)).text)![0]
    assert.equal((await cy.get(picture)).status, 200)
    await settings.save(f.sql, { linkPreviews: false })
    assert.doesNotMatch((await cy.get(place.path)).text, /class="link-card"/)
  } finally {
    await settings.save(f.sql, { linkPreviews: false })
    previews.allow = undefined
    site.close()
  }
})

test('search engines and shared links', async () => {
  const guest = f.visitor()
  const shown = await write(bo, 'For </script> all', { body: 'The <b>start</b> & ||secret||' })
  const hidden = await write(f.admin, 'Staff only', {}, 'staff')
  const robots = (await guest.get('/robots.txt')).text
  assert.match(robots, /Sitemap: http:\/\/forum\.test\/sitemap\.xml/)
  const index = (await guest.get('/sitemap.xml')).text
  const parts = [...index.matchAll(/<loc>http:\/\/forum\.test(.*?)<\/loc>/g)].map((m) => m[1]!)
  assert.deepEqual(parts, ['/sitemap/places.xml', '/sitemap/0.xml'])
  const places = (await f.admin.get(parts[0]!)).text
  assert.match(places, /\/s\/general</)
  assert.doesNotMatch(places, /staff|redundancies/)
  // Also for an admin, because anyone may get the same copy.
  const topics = (await f.admin.get(parts[1]!)).text
  assert.ok(topics.includes(`http://forum.test${shown.path}<`))
  assert.ok(!topics.includes(hidden.path))
  assert.equal((await guest.get('/sitemap/999.xml')).status, 404)
  const { text } = await guest.get(shown.path)
  assert.match(text, new RegExp(`<link rel="canonical" href="http://forum.test${shown.path}"`))
  assert.match(text, /<meta property="og:title" content="For &lt;\/script&gt; all"/)
  const data = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(text)![1]!)
  assert.equal(data.headline, 'For </script> all')
  assert.doesNotMatch(text.slice(0, text.indexOf('</head>')), /secret/)
  assert.doesNotMatch((await cy.get(shown.path)).text, /ld\+json/)
})
