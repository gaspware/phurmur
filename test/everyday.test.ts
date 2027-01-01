import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { addressed, quote, renderMarkdown } from '../src/core/markdown.ts'
import { stripImage } from '../src/core/strip.ts'
import { toQuery } from '../src/forum/search.ts'
import { testForum, type TestForum } from './helpers.ts'

type Person = Awaited<ReturnType<TestForum['member']>>
let f: TestForum
let bo: Person, cy: Person, mo: Person
before(async () => {
  f = await testForum()
  ;[bo, cy, mo] = [await f.member('bo'), await f.member('cy'), await f.member('mo', 'Moderators')]
  await f.admin.post('/admin/sections', { name: 'Staff' })
  const [staff] = await f.sql`SELECT id FROM sections WHERE slug = 'staff'`
  const groups = await f.sql<{ id: string }[]>`SELECT id FROM groups WHERE system IN ('guests', 'members', 'moderators')`
  await f.admin.post(`/admin/sections/${staff!.id}/permissions`, Object.fromEntries(groups.map((g) => [`${g.id}/section.view`, 'no'])))
})
after(() => f.close())

const write = async (who: Person | TestForum['admin'], title: string, body = 'Text', section = 'general') => {
  const { location, text } = await who.post(`/s/${section}/new`, { title, body })
  assert.ok(location, text)
  const id = location!.split('/')[2]!
  return { path: location!, id, post: await postId(id, 1) }
}
const postId = async (topic: string, number: number) => (await f.sql`SELECT id FROM posts WHERE topic_id = ${topic} AND number = ${number}`)[0]?.id as string
const reply = async (who: Person | TestForum['admin'], topic: string, body: string) => {
  const res = await who.post(`/t/${topic}/reply`, { body })
  assert.equal(res.status, 303, res.text)
  return Number(res.location!.split('#post-')[1])
}
const notices = async (who: Person) => [...(await who.get('/notifications')).text.matchAll(/<a href="\/notifications\/\d+">(.*?)<\/a>/g)].map((m) => m[1]!)
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test('mentions, quotes and images in Markdown', () => {
  const members = new Set(['bo'])
  const html = renderMarkdown('Hi @Bo, @nobody, `@bo` a@bo.test [x @bo](/y)', { members })
  assert.equal(html.match(/href="\/u\//g)?.length, 1)
  assert.match(html, /<a class="mention" href="\/u\/Bo">@Bo<\/a>, @nobody/)
  const own = `/uploads/${'a'.repeat(32)}.png`
  assert.match(renderMarkdown(`![A "b"](${own})`), /<img src="\/uploads\/a+\.png" alt="A &quot;b&quot;" loading="lazy">/)
  for (const src of ['https://tracker.test/a.png', '//tracker.test/a.png', '/uploads/../x.png', `/uploads/${'a'.repeat(32)}.svg`]) assert.doesNotMatch(renderMarkdown(`![x](${src})`), /<img/)
  assert.match(quote('bo', '1', `![a](${own})`), /\n> \[a\]/)
  const text = `${quote('bo wrote:', '12', '> old @cy\n\nnew @cy\nline')}Yes @dee, and \`@eve\``
  assert.equal(text.split('\n').slice(0, 4).join('|'), '> [bo wrote:](/posts/12)|>|> new @cy|> line')
  assert.deepEqual(addressed(text), { names: ['dee'], quoted: ['12'] })
})

test('pictures lose where they were taken, and keep the right way up', () => {
  const part = (marker: number, data: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255]), data])
  const exif = Buffer.concat([Buffer.from('Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0', 'latin1'), Buffer.from('GPS 59.9 10.7')])
  const scan = Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd9])
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), part(0xe0, Buffer.from('JFIF\0')), part(0xe1, exif), part(0xfe, Buffer.from('a secret')), part(0xdb, Buffer.alloc(3)), part(0xda, Buffer.from([0])), scan, Buffer.from('second picture GPS')])
  const clean = stripImage(jpeg, 'jpg')!
  assert.doesNotMatch(clean.toString('latin1'), /GPS|secret|second/)
  assert.match(clean.toString('latin1'), /JFIF/)
  assert.ok(clean.subarray(-7).equals(scan))
  assert.equal(clean[clean.indexOf('Exif') + 6 + 8 + 2 + 9], 6)
  // Cleaning twice changes nothing more.
  assert.ok(stripImage(clean, 'jpg')!.includes(Buffer.from('JFIF')))
  const chunk = (type: string, data: string) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(type + data, 4, 'latin1'); return b }
  const noted = Buffer.concat([png.subarray(0, 33), chunk('tEXt', 'place'), chunk('eXIf', 'x'), png.subarray(33)])
  assert.ok(stripImage(noted, 'png')!.equals(png))
  const riff = (type: string, data: Buffer) => { const b = Buffer.alloc(8 + data.length + (data.length % 2)); b.write(type, 0); b.writeUInt32LE(data.length, 4); data.copy(b, 8); return b }
  const webp = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), riff('VP8X', Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), riff('VP8 ', Buffer.from('abc')), riff('EXIF', Buffer.from('place'))])
  const plain = stripImage(webp, 'webp')!
  assert.doesNotMatch(plain.toString('latin1'), /place|EXIF/)
  assert.equal(plain[20], 0)
  assert.equal(plain.readUInt32LE(4), plain.length - 8)
  for (const [data, kind] of [[jpeg.subarray(0, 30), 'jpg'], [png.subarray(0, 40), 'png'], [webp.subarray(0, 25), 'webp']] as const) assert.equal(stripImage(Buffer.from(data), kind), null, kind)
})

test('editing', async () => {
  const topic = await write(bo, 'Frist', 'one')
  await reply(cy, topic.id, 'two')
  assert.equal((await cy.get(`/posts/${topic.post}/edit`)).status, 404)
  assert.equal((await cy.post(`/posts/${topic.post}/edit`, { title: 'x', body: 'x' })).status, 404)
  assert.equal((await f.visitor().get(`/posts/${topic.post}/edit`)).status, 404)
  assert.match((await bo.get(`/posts/${topic.post}/edit`)).text, /value="Frist"/)
  assert.equal((await bo.post(`/posts/${topic.post}/edit`, { title: '', body: 'x' })).status, 400)
  await bo.post(`/posts/${topic.post}/edit`, { title: 'First', body: 'changed' })
  const page = (await cy.get((await cy.get(`/t/${topic.id}`)).location!)).text
  assert.match(page, /<h1>First<\/h1>[\s\S]*Edited[\s\S]*changed/)
  assert.doesNotMatch(page, /Earlier versions/)
  assert.equal((await bo.get(`/posts/${topic.post}/history`)).status, 404)
  assert.match((await mo.get(`/posts/${topic.post}/history`)).text, /<h2>Frist<\/h2>[\s\S]*one/)
  // Saving without a change isn't an edit.
  await cy.post(`/posts/${await postId(topic.id, 2)}/edit`, { body: 'two' })
  assert.equal((await f.sql`SELECT 1 FROM post_edits WHERE post_id = ${await postId(topic.id, 2)}`).length, 0)
  await mo.post(`/posts/${await postId(topic.id, 2)}/edit`, { body: 'calmer' })
  assert.match((await mo.get('/moderation/log')).text, /edited a post in/)
  // An edit can't bring in what a new post would have to wait for.
  await f.forum.settings.save(f.sql, { heldWords: ['casino'] })
  const held = await bo.post(`/posts/${topic.post}/edit`, { title: 'First', body: 'casino' })
  assert.equal(held.status, 400)
  assert.match(held.text, /A moderator has to look/)
  await f.forum.settings.save(f.sql, { heldWords: [] })
  await mo.post(`/t/${topic.id}/moderate`, { action: 'lock' })
  assert.equal((await bo.get(`/posts/${topic.post}/edit`)).status, 404)
  await mo.post(`/t/${topic.id}/moderate`, { action: 'unlock' })

  // Deleting your own hides it, and not a topic others have answered.
  assert.equal((await bo.post(`/posts/${topic.post}/withdraw`)).status, 404)
  assert.equal((await bo.post(`/posts/${await postId(topic.id, 2)}/withdraw`)).status, 404)
  assert.equal((await cy.post(`/posts/${await postId(topic.id, 2)}/withdraw`)).status, 303)
  assert.doesNotMatch((await cy.get(`/t/${topic.id}/first`)).text, /calmer/)
  assert.match((await mo.get(`/t/${topic.id}/first`)).text, /calmer/)
  assert.equal((await bo.post(`/posts/${topic.post}/withdraw`)).location, '/s/general')
  assert.equal((await bo.get(`/t/${topic.id}/first`)).status, 404)
})

test('preview, drafts and quotes', async () => {
  const topic = await write(bo, 'Drafting', 'Some **words**\n\n> older')
  const shown = await cy.post('/s/general/new', { title: 'T', body: '*hm*', action: 'preview' })
  assert.match(shown.text, /<em>hm<\/em>[\s\S]*value="T"[\s\S]*\*hm\*<\/textarea>/)
  const saved = await cy.post(`/t/${topic.id}/reply`, { body: 'half a', action: 'draft' })
  assert.match(saved.text, /Draft saved[\s\S]*half a<\/textarea>/)
  assert.match((await cy.get(topic.path)).text, /This is your draft[\s\S]*half a<\/textarea>/)
  assert.doesNotMatch((await bo.get(topic.path)).text, /half a/)
  assert.match((await cy.get('/drafts')).text, /Reply in “Drafting”/)
  const quoted = (await cy.get(`${topic.path}?quote=${topic.post}`)).text
  assert.match(quoted, new RegExp(`half a\\n\\n&gt; \\[bo wrote:\\]\\(/posts/${topic.post}\\)\\n&gt;\\n&gt; Some \\*\\*words\\*\\*\\n\\n</textarea>`))
  await reply(cy, topic.id, 'whole')
  assert.doesNotMatch((await cy.get(topic.path)).text, /half a/)
  // What public/write.js sends.
  assert.equal((await cy.post('/drafts', { topic: topic.id, body: 'auto' })).text, '{"saved":true}')
  assert.match((await cy.get(topic.path)).text, /auto<\/textarea>/)
  await cy.post('/drafts', { topic: topic.id, body: '' })
  assert.doesNotMatch((await cy.get(topic.path)).text, /your draft/)
  const secret = await write(f.admin, 'Secret', 'hush', 'staff')
  assert.equal((await cy.post('/drafts', { topic: secret.id, body: 'x' })).status, 400)
  assert.equal((await f.visitor().post('/drafts', { topic: topic.id, body: 'x' })).status, 400)
  assert.doesNotMatch((await cy.get(`${topic.path}?quote=${secret.post}`)).text, /hush/)
})

test('images and pictures of members', async () => {
  const topic = await write(mo, 'Photos')
  const res = await bo.upload(`/t/${topic.id}/reply`, png, 'my [cat].png', 'image', { body: 'Look:', action: 'image' })
  const [, markdown, file] = /(!\[my cat\]\(\/uploads\/([0-9a-f]{32}\.png)\))/.exec(res.text)!
  assert.match(res.text, /Look:\n\n!\[my cat\]/)
  await reply(bo, topic.id, `Look: ${markdown}`)
  assert.match((await f.visitor().get(topic.path)).text, new RegExp(`<img src="/uploads/${file}" alt="my cat"`))
  const image = await f.visitor().get(`/uploads/${file}`)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.match(image.headers.get('content-security-policy')!, /sandbox/)
  assert.match((await bo.upload('/uploads', png, 'a.png', 'file')).text, /^\{"markdown":/)
  assert.equal((await f.visitor().upload('/uploads', png, 'a.png', 'file')).status, 400)
  const svg = await bo.upload('/uploads', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'a.svg', 'file')
  assert.match(svg.text, /can’t be added/)
  assert.match((await bo.upload('/uploads', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'a.png', 'file')).text, /not an image/)

  assert.equal((await bo.upload('/account/avatar', png, 'me.png', 'image')).status, 303)
  assert.match((await cy.get(topic.path)).text, /<span class="avatar" aria-hidden="true"><img src="\/uploads\//)
  assert.match((await bo.upload('/account/avatar', Buffer.concat([png, Buffer.alloc(1024 * 1024)]), 'me.png', 'image')).text, /too large/)

  // Only what nothing uses goes, and not at once.
  const dir = join(f.forum.config.dataDir, 'uploads')
  assert.equal((await readdir(dir)).length, 3)
  await f.forum.uploads.cleanUp()
  assert.equal((await readdir(dir)).length, 3)
  await f.sql`UPDATE uploads SET created_at = now() - interval '2 days'`
  await f.forum.uploads.cleanUp()
  assert.equal((await readdir(dir)).length, 2)
  assert.ok((await readFile(join(dir, file!))).equals(png))
  await mo.post('/u/bo/moderate', { reason: 'Picture', length: '0', picture: 'yes' })
  await f.admin.post(`/posts/${await postId(topic.id, 2)}/delete`)
  await f.forum.uploads.cleanUp()
  assert.equal((await readdir(dir)).length, 0)
})

test('unread topics', async () => {
  const [bo, cy] = [await f.member('bo2'), await f.member('cy2')]
  await cy.post('/unread')
  const topic = await write(bo, 'News')
  assert.match((await cy.get('/unread')).text, /News/)
  assert.match((await cy.get('/s/general')).text, new RegExp(`href="/unread/${topic.id}"`))
  assert.match((await cy.get('/')).text, /General<\/a> <span class="tag new">/)
  assert.doesNotMatch((await f.visitor().get('/')).text, /tag new/)
  await cy.get(topic.path)
  await bo.get(topic.path)
  assert.doesNotMatch((await cy.get('/unread')).text, /News/)
  await reply(bo, topic.id, 'more')
  await reply(bo, topic.id, 'and more')
  assert.equal((await cy.get(`/unread/${topic.id}`)).location, `${topic.path}#post-2`)
  assert.match((await cy.get(topic.path)).text, /New since your last visit<\/p><article class="post" id="post-2">/)
  assert.doesNotMatch((await cy.get(topic.path)).text, /New since/)
  await reply(bo, topic.id, 'again')
  await cy.post('/unread')
  assert.match((await cy.get('/unread')).text, /read everything/)
  // Nothing about sections someone can't see.
  await write(f.admin, 'Plans', 'x', 'staff')
  assert.doesNotMatch((await cy.get('/unread')).text, /Plans/)
  assert.doesNotMatch((await cy.get('/')).text, /tag new/)
})

test('notifications in the forum and by email', async () => {
  const [bo, cy, dee] = [await f.member('bo3'), await f.member('cy3'), await f.member('dee3')]
  await f.forum.settings.save(f.sql, { smtpHost: 'mail.test', mailFrom: 'forum@example.com' })
  const due = async () => {
    await f.sql`UPDATE jobs SET run_at = now() WHERE name = 'notices'`
    const handler = f.forum.jobs.handler
    f.forum.jobs.handler = (name) => (name === 'mail' ? undefined : handler(name))
    await f.forum.jobs.run()
    f.forum.jobs.handler = handler
    const sent = await f.outbox()
    await f.sql`DELETE FROM jobs`
    return sent
  }
  await f.sql`DELETE FROM jobs`
  const topic = await write(bo, 'Boats', 'Hi @CY3 and @bo3')
  assert.deepEqual(await notices(cy), ['bo3 mentioned you in “Boats”'])
  assert.deepEqual(await notices(bo), [])
  assert.match((await cy.get('/')).text, /Notifications \(1\)/)
  const [mention] = await due()
  assert.equal(mention!.to, 'cy3@example.com')
  assert.equal(mention!.subject, '[Test forum] bo3 mentioned you in “Boats”')
  assert.match(mention!.text, /Hi @CY3[\s\S]*http:\/\/forum\.test\/t\/\d+\/boats#post-1/)
  await cy.get(topic.path)
  assert.doesNotMatch((await cy.get('/')).text, /Notifications \(/)

  // The author follows. Several replies make one line and one message.
  await reply(cy, topic.id, 'r1')
  await reply(cy, topic.id, `${quote('bo3 wrote:', topic.post, 'Hi')}r2`)
  await reply(dee, topic.id, 'r3')
  await reply(dee, topic.id, 'r4')
  assert.deepEqual(await notices(bo), ['cy3 quoted you in “Boats”', '3 new replies in “Boats”'])
  assert.deepEqual((await due()).map((m) => `${m.to} ${m.subject.slice(13)}`).sort(), ['bo3@example.com 3 new replies in “Boats”', 'bo3@example.com cy3 quoted you in “Boats”', 'cy3@example.com 2 new replies in “Boats”'])
  await bo.get(topic.path)
  await reply(dee, topic.id, 'r5')
  await bo.get(topic.path)
  assert.ok(!(await due()).some((m) => m.to.startsWith('bo3')), 'no mail about what was read')

  // Stopping, with the button in the mail program, which sends no Origin.
  await reply(dee, topic.id, 'r6')
  const stop = (await due()).find((m) => m.to.startsWith('bo3'))!.unsubscribe!.replace('http://forum.test', '')
  assert.match((await f.visitor().get(stop)).text, /Stop following this topic/)
  assert.equal((await f.visitor().post(`${stop.slice(0, -4)}AAAA`, {}, { origin: '' })).status, 404)
  assert.equal((await f.visitor().post(stop, { 'List-Unsubscribe': 'One-Click' }, { origin: 'https://mail.test' })).status, 200)
  await bo.post('/notifications')
  await reply(dee, topic.id, 'r7')
  assert.ok(!(await notices(bo)).some((n) => n.startsWith('dee3 replied in') && n.includes('r7')))
  assert.doesNotMatch((await bo.get('/')).text, /Notifications \(/)
  await bo.post(`/t/${topic.id}/follow`, { follow: 'yes' })
  await bo.post('/account/preferences', { emailAbout: 'mentions' })
  await reply(dee, topic.id, 'r8 @bo3')
  await bo.post('/notifications')
  await reply(dee, topic.id, 'r9')
  assert.match((await bo.get('/')).text, /Notifications \(1\)/)
  assert.ok(!(await due()).some((m) => m.to.startsWith('bo3')))

  // Not about what someone may not see, before or after.
  const secret = await write(f.admin, 'Staff only', '@bo3 look', 'staff')
  assert.ok(!(await notices(bo)).some((n) => n.includes('Staff only')))
  const moved = await write(cy, 'Moving', '@bo3 look')
  assert.match((await bo.get('/')).text, /Notifications \(2\)/)
  await f.admin.post(`/t/${moved.id}/moderate`, { action: 'move', section: (await f.sql`SELECT section_id FROM topics WHERE id = ${secret.id}`)[0]!.section_id })
  assert.ok(!(await notices(bo)).some((n) => n.includes('Moving')))
  assert.ok(!(await due()).some((m) => m.subject.includes('Moving')))

  // An edit tells only those it adds, and approval tells the author.
  const open = await write(cy, 'Edited', 'hi @bo3')
  await cy.post(`/posts/${open.post}/edit`, { title: 'Edited', body: 'hi @bo3 @dee3' })
  assert.equal((await notices(bo)).filter((n) => n.includes('Edited')).length, 1)
  assert.equal((await notices(dee)).filter((n) => n.includes('Edited')).length, 1)
  await f.forum.settings.save(f.sql, { approveFirst: 1 })
  const eve = await f.member('eve3')
  const first = await write(eve, 'Hello', 'I am new, @dee3')
  assert.ok(!(await notices(dee)).some((n) => n.includes('Hello')))
  await mo.post(`/posts/${first.post}/moderate`, { action: 'show' })
  assert.ok((await notices(dee)).some((n) => n === 'eve3 mentioned you in “Hello”'))
  assert.deepEqual(await notices(eve), ['Your topic “Hello” was approved'])
  await f.forum.settings.save(f.sql, { approveFirst: 0, smtpHost: '' })
  assert.deepEqual(f.errors, [])
})

test('merging carries followers, drafts and notifications along', async () => {
  const [bo, cy] = [await f.member('bo4'), await f.member('cy4')]
  const [a, b] = [await write(bo, 'Old place', '@cy4'), await write(cy, 'New place')]
  await cy.post('/drafts', { topic: a.id, body: 'kept' })
  await mo.post(`/t/${a.id}/moderate`, { action: 'merge', into: b.id })
  assert.match((await cy.get(b.path)).text, /kept<\/textarea>/)
  assert.ok((await f.sql`SELECT 1 FROM follows WHERE user_id = ${bo.id} AND topic_id = ${b.id}`).length)
  assert.deepEqual(await notices(cy), ['bo4 mentioned you in “New place”'])
})

test('search', async () => {
  assert.equal(toQuery('sea bo'), `('sea':*) & ('bo':*)`)
  assert.equal(toQuery(`"deep sea" -fish it's`), `('deep' <-> 'sea') & ('it' <-> 's':*) & !('fish':*)`)
  for (const nothing of ['', '-x', '!!! & |', '""']) assert.equal(toQuery(nothing), null)
  const [bo] = [await f.member('bo5')]
  const a = await write(bo, 'Blåbær på fjellet', 'Turen gikk fint. See example.com/maps/north.')
  await reply(bo, a.id, 'Berries <b>everywhere</b>')
  const secret = await write(f.admin, 'Blåbær budget', 'x', 'staff')
  const find = async (query: string, who: { get: Person['get'] } = f.visitor()) => {
    const { text, status } = await who.get(`/search?${query}`)
    assert.equal(status, 200)
    return [...text.matchAll(/<h2><a href="(\/t\/[^"]*)"/g)].map((m) => m[1]!)
  }
  assert.deepEqual(await find('q=blåb'), [`${a.path}#post-1`])
  assert.deepEqual(await find('q=BLÅBÆR fint'), [`${a.path}#post-1`])
  assert.deepEqual(await find('q=maps north'), [`${a.path}#post-1`])
  assert.deepEqual(await find('q="gikk turen"'), [])
  assert.deepEqual(await find('q=blåbær&author=nobody'), [])
  assert.deepEqual((await find('q=&author=bo5')).length, 2)
  assert.deepEqual((await find('q=blåbær', f.admin)).length, 2)
  assert.deepEqual(await find(`q=blåbær&section=${(await f.sql`SELECT section_id FROM topics WHERE id = ${secret.id}`)[0]!.section_id}`), [])
  const { text } = await f.visitor().get('/search?q=everywhere')
  assert.match(text, /&lt;\u200bb&gt;<mark>everywhere<\/mark>/)
  await bo.post(`/posts/${a.post}/edit`, { title: 'Tyttebær', body: 'nothing' })
  assert.deepEqual(await find('q=blåbær'), [])
  assert.equal((await find('q=tytte')).length, 1)
  await mo.post(`/posts/${a.post}/moderate`, { action: 'hide' })
  assert.deepEqual(await find('q=tytte'), [])
  assert.deepEqual(await find('q=everywhere', mo), [])
})

test('feeds hold what visitors see', async () => {
  const bo = await f.member('bo6')
  await write(bo, 'Feed & <b>', 'See [this](/p/x) \u0007 @mo')
  const { text, headers } = await f.admin.get('/feed.xml')
  assert.match(headers.get('content-type')!, /atom/)
  assert.match(text, /<title>Feed &amp; &lt;b&gt;<\/title>/)
  assert.match(text, /href=&quot;http:\/\/forum\.test\/p\/x&quot;/)
  assert.doesNotMatch(text, /Plans|Secret|\u0007/)
  assert.equal((await f.visitor().get('/s/general/feed.xml')).status, 200)
  assert.equal((await f.admin.get('/s/staff/feed.xml')).status, 404)
  assert.match((await f.visitor().get('/s/general')).text, /rel="alternate" type="application\/atom\+xml"/)
})
