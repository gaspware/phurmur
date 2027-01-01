import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { inLanguage, readLanguages, t, tn, translator, wantedLanguage } from '../src/core/i18n.ts'
import { Notices } from '../src/members/notices.ts'
import { ownWords } from '../src/members/mail-in.ts'
import { levelsJob } from '../src/members/levels.ts'
import { testForum, type TestForum } from './helpers.ts'
import { missingTexts } from './texts.ts'

let f: TestForum
let section: string
before(async () => {
  f = await testForum()
  section = (await f.sql<{ id: string }[]>`SELECT id FROM sections`)[0]!.id
})
after(() => f.close())

const groupId = (name: string) => f.forum.permissions.groups.find((g) => g.name === name)!.id
const topic = async (authorId: string, title = 'A topic') => f.forum.createTopic({ sectionId: section, authorId, title, body: 'Text of the topic' })

test('every language has every text, with the same {names}', () => {
  for (const { file, missing, unknown, wrong } of missingTexts()) assert.deepEqual({ missing, unknown, wrong }, { missing: [], unknown: [], wrong: [] }, `${file}. Run: npm run languages <code>`)
})

test('languages: plurals, extensions, what browsers ask for, and wrong files', async () => {
  assert.equal(inLanguage('nb', () => t('Sign in')), 'Logg inn')
  assert.equal(inLanguage('xx', () => t('Sign in')), 'Sign in')
  assert.equal(inLanguage('nb', () => tn('{n} reply', '{n} replies', 3)), '3 svar')
  const own = translator(new Map([['nb', { '{n} boats': { one: '{n} båt', other: '{n} båter' }, 'Sign in': 'Kom inn' }]]))
  assert.deepEqual(inLanguage('nb', () => [own.tn('{n} boat', '{n} boats', 1), own.tn('{n} boat', '{n} boats', 2), own.t('Sign in'), own.t('Sign out')]), ['1 båt', '2 båter', 'Kom inn', 'Logg ut'])
  assert.equal(own.tn('{n} boat', '{n} boats', 1), '1 boat')
  assert.deepEqual(['nn-NO,nn;q=0.9', 'fr, en;q=0.5', 'nb', 'fr', undefined].map(wantedLanguage), ['nb', 'en', 'nb', null, null])
  const folder = await mkdtemp(join(tmpdir(), 'languages-'))
  await writeFile(join(folder, 'de.json'), '{"Save": 1}')
  assert.throws(() => readLanguages(folder), /languages\/de\.json/)
})

test('a member reads the forum in the language they chose, and the rest in that of the forum', async () => {
  const nora = await f.member('nora')
  await nora.post('/account/preferences', { language: 'nb', emailAbout: 'all', summary: 'none', messagesFrom: 'all', autoFollow: 'yes' })
  const page = (await nora.get('/account')).text
  assert.match(page, /<html lang="nb">/)
  assert.match(page, /Innstillinger|Valg/)
  assert.match((await f.visitor().get('/')).text, /<html lang="en">/)
  await nora.post('/account/preferences', { language: 'nonsense' })
  assert.match((await nora.get('/')).text, /<html lang="en">/)
  await nora.post('/account/preferences', { language: 'nb', emailAbout: 'all' })

  // Emails and notifications are in the language of who gets them, whoever caused them.
  await f.forum.settings.save(f.sql, { smtpHost: 'smtp.example.com', mailFrom: 'forum@example.com' })
  const x = await topic(nora.id, 'Båten')
  await f.admin.post(`/t/${x.id}/reply`, { body: 'Hello @nora' })
  const [notice] = await f.sql<{ id: string }[]>`SELECT id FROM notifications WHERE user_id = ${nora.id} ORDER BY id DESC LIMIT 1`
  await new Notices(f.forum).mail({ ids: [notice!.id] })
  const mail = (await f.outbox()).at(-1)!
  assert.match(mail.subject, /ada nevnte deg i «Båten»/)
  await f.forum.settings.save(f.sql, { smtpHost: '', mailFrom: '' })

  // An admin changes it for everyone who didn't choose.
  await f.admin.post('/admin', { name: 'Test forum', language: 'nb', logo: '', icon: '', headerLinks: '', footerLinks: '' })
  const visitor = (await f.visitor().get('/')).text
  assert.match(visitor, /<html lang="nb">/)
  assert.match(visitor, /Siste emner/)
  await f.admin.post('/admin', { name: 'Test forum', language: 'en', logo: '', icon: '', headerLinks: '', footerLinks: '' })
  assert.match((await f.visitor().get('/')).text, /Latest topics/)
})

test('an answer to an email in any language is cut at the line', () => {
  assert.equal(ownWords('Takk!\n\nAda skrev:\n> -- Skriv svaret ditt over denne linjen --\n> Hei'), 'Takk!')
})

test('the setup speaks the language of the browser, and the forum keeps it', async () => {
  const fresh = await testForum({ setUp: false })
  try {
    const v = fresh.visitor()
    const headers = { 'accept-language': 'nb-NO,nb;q=0.9,en;q=0.8' }
    await v.post('/setup', { code: 'test-setup-code', name: 'Min', username: 'ada', email: 'ada@example.com', password: 'correct horse battery' }, headers)
    assert.equal(fresh.forum.settings.all.language, 'nb')
    assert.match((await v.get('/')).text, /Generelt/)
  } finally {
    await fresh.close()
    await f.forum.settings.save(f.sql, { language: 'en' })
  }
})

test('members join a group by themselves and leave it after a warning', async () => {
  const { sql, forum, admin } = f
  const old = await f.member('olga')
  const fresh = await f.member('fred')
  const chosen = await f.member('carla')
  await sql`UPDATE users SET created_at = now() - interval '20 days' WHERE id = ${old.id}`
  await admin.post('/admin/groups/levels')
  const regulars = groupId('Regulars')
  const members = async () => (await sql<{ name: string; self: boolean }[]>`SELECT username AS name, by_itself AS self FROM user_groups JOIN users ON users.id = user_id WHERE group_id = ${regulars} ORDER BY 1`).map((x) => `${x.name} ${x.self}`)
  assert.deepEqual(await members(), [])
  await admin.post(`/admin/members/${chosen.id}`, { [`group-${regulars}`]: 'yes' })

  const bad = await admin.post(`/admin/groups/${regulars}`, { name: 'Regulars', auto: 'yes', days: 'x', posts: '1', clean: '30' })
  assert.equal(bad.status, 400)
  const x = await topic(old.id)
  await topic(fresh.id)
  await admin.post(`/admin/groups/${regulars}`, { name: 'Regulars', shown: 'yes', auto: 'yes', days: '14', posts: '1', clean: '30' })
  assert.deepEqual(await members(), ['carla false', 'olga true'])
  assert.match((await admin.get(`/t/${x.id}/a-topic`)).text, /olga<\/a><span class="tag">Regulars/)

  // What the group may do counts, and only for who is in it.
  await admin.post('/admin/groups/permissions', { [`${groupId('Members')}/tag.create`]: 'no', [`${regulars}/tag.create`]: 'yes' })
  assert.equal((await forum.whoIs(old.id))!.can('tag.create'), true)
  assert.equal((await forum.whoIs(fresh.id))!.can('tag.create'), false)

  await sql`INSERT INTO warnings (user_id, reason) VALUES (${old.id}, 'No')`
  await levelsJob(forum)
  assert.deepEqual(await members(), ['carla false'])
  await sql`UPDATE warnings SET created_at = now() - interval '31 days'`
  await levelsJob(forum)
  assert.deepEqual(await members(), ['carla false', 'olga true'])
  const notices = await old.get('/notifications')
  assert.match(notices.text, /You are now in the group “Regulars”/)

  await sql`UPDATE users SET suspended_until = now() + interval '1 day', suspended_reason = 'x' WHERE id = ${old.id}`
  await levelsJob(forum)
  assert.deepEqual(await members(), ['carla false'])
  await admin.post(`/admin/groups/${regulars}`, { name: 'Friends', days: '', posts: '', clean: '' })
  assert.deepEqual(await members(), ['carla false'])
  assert.equal((await fresh.post(`/admin/groups/${regulars}`, { name: 'Mine' })).status, 404)
  assert.equal((await admin.get(`/admin/groups/${groupId('Members')}`)).status, 404)
})

test('statistics count days without saying who', async () => {
  const { sql, forum, admin } = f
  // What the tests before this one looked at.
  await forum.stats.save()
  await sql`TRUNCATE day_counts`
  const v = f.visitor()
  await v.get('/nothing')
  await admin.get('/admin')
  forum.stats.seen('Mozilla/5.0')
  forum.stats.seen('Googlebot/2.1')
  forum.stats.seen(undefined)
  await forum.stats.save()
  await forum.stats.save()
  const rows = await sql<{ name: string; n: string }[]>`SELECT name, n FROM day_counts ORDER BY name`
  assert.equal(rows.find((r) => r.name === 'views')!.n, '1')
  assert.ok(Number(rows.find((r) => r.name === 'members')!.n) > 1)
  await sql`UPDATE posts SET created_at = now() - interval '40 days' WHERE id = (SELECT min(id) FROM posts)`
  for (const period of ['month', 'quarter', 'year', 'constructor']) {
    const page = await admin.get(`/admin/statistics?period=${period}`)
    assert.equal(page.status, 200)
    assert.match(page.text, /<svg class="bars"/)
  }
  assert.equal((await v.get('/admin/statistics')).status, 404)
})

/** Makes a key as the member would. */
async function keyOf(v: { post: TestForum['admin']['post'] }, write: boolean): Promise<string> {
  const page = await v.post('/account/keys', { name: 'A program', ...(write ? { write: 'yes' } : {}) })
  return /<code>(phurmur_[^<]+)<\/code>/.exec(page.text)![1]!
}

test('the API shows what its owner may see, and nothing with a wrong key', async () => {
  const { forum, sql, admin } = f
  const v = f.visitor()
  const json = async (path: string, key?: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const res = await v.send(`/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: 'https://elsewhere.example', ...(key ? { authorization: `Bearer ${key}` } : {}) } })
    return { status: res.status, headers: res.headers, body: JSON.parse(res.text) }
  }
  const secret = (await sql<{ id: string }[]>`INSERT INTO sections (slug, name) VALUES ('secret', 'Secret') RETURNING id`)[0]!.id
  await forum.permissions.load(sql)
  for (const g of ['Guests', 'Members']) await forum.permissions.set(sql, groupId(g), secret, 'section.view', false)
  await forum.permissions.load(sql)
  const hidden = await forum.createTopic({ sectionId: secret, authorId: null, title: 'Plans', body: 'Secret plans' })

  const paul = await f.member('paul')
  assert.equal((await paul.get('/account/keys')).status, 404)
  await forum.permissions.set(sql, groupId('Members'), null, 'api.use', true)
  await forum.permissions.load(sql)
  await sql`UPDATE sessions SET proved_at = now() - interval '1 hour' WHERE user_id = ${paul.id}`
  assert.match((await paul.post('/account/keys', { name: 'x' })).location!, /^\/account\/prove/)
  assert.equal((await paul.post('/account/prove?next=/account/keys', { password: 'correct horse battery' })).location, '/account/keys')
  const reads = await keyOf(paul, false)
  const writes = await keyOf(paul, true)
  assert.ok(!(await paul.get('/account/keys')).text.includes(reads))

  const start = await json('')
  assert.equal(start.body.member, null)
  assert.equal(start.headers.get('access-control-allow-origin'), '*')
  assert.equal((await json('', reads)).body.member, 'paul')
  for (const wrong of ['phurmur_no', 'x']) assert.equal((await json('', wrong)).status, 401)
  // A cookie is not a key.
  assert.equal(JSON.parse((await paul.get('/api/v1')).text).member, null)

  for (const key of [undefined, reads]) {
    assert.ok(!(await json('/sections', key)).body.sections.some((s: { name: string }) => s.name === 'Secret'))
    assert.ok(!JSON.stringify((await json('/topics', key)).body).includes('Plans'))
    for (const path of [`/topics/${hidden.id}`, `/topics/${hidden.id}/posts`, `/sections/${secret}/topics`, '/nothing']) assert.equal((await json(path, key)).status, 404)
    assert.equal((await json('/search?q=plans', key)).body.results.length, 0)
  }
  const boss = await keyOf(admin, true)
  assert.equal((await json(`/topics/${hidden.id}`, boss)).body.topic.title, 'Plans')

  // Writing
  const place = `/sections/${section}/topics`
  assert.equal((await json(place, undefined, { title: 'A', markdown: 'B' })).status, 401)
  assert.equal((await json(place, reads, { title: 'A', markdown: 'B' })).status, 403)
  assert.equal((await json(place, writes, { title: 'A' })).status, 400)
  assert.equal((await json(place, writes, { title: '', markdown: 'B' })).status, 422)
  assert.equal((await json(`/sections/${secret}/topics`, writes, { title: 'A', markdown: 'B' })).status, 404)
  const made = await json(place, writes, { title: 'From a  program', markdown: '**Hi**' })
  assert.equal(made.status, 201)
  assert.deepEqual([made.body.topic.title, made.body.topic.author, made.body.topic.tags], ['From a program', 'paul', []])
  const reply = await json(`/topics/${made.body.topic.id}/posts`, writes, { markdown: 'More' })
  assert.equal(reply.body.post.number, 2)
  const posts = (await json(`/topics/${made.body.topic.id}/posts`)).body.posts
  assert.match(posts[0].html, /<strong>Hi<\/strong>/)
  const changed = await json(`/posts/${posts[0].id}`, writes, { title: 'New title' }, 'PATCH')
  assert.match(changed.body.post.url, /new-title/)
  assert.equal(changed.body.post.markdown, '**Hi**')
  const other = await topic((await sql<{ id: string }[]>`SELECT id FROM users WHERE username = 'ada'`)[0]!.id)
  const [theirs] = await sql<{ id: string }[]>`SELECT id FROM posts WHERE topic_id = ${other.id}`
  assert.equal((await json(`/posts/${theirs!.id}`, writes, { markdown: 'Mine now' }, 'PATCH')).status, 403)

  // Held for a moderator: others don't see it.
  await forum.settings.save(sql, { heldWords: ['casino'] })
  const held = await json(`/topics/${other.id}/posts`, writes, { markdown: 'casino' })
  assert.deepEqual([held.status, held.body.post.state], [202, 'waiting'])
  assert.equal((await json(`/posts/${held.body.post.id}`)).status, 404)
  await forum.settings.save(sql, { heldWords: [] })

  // Suspended: reads, doesn't write. Without the permission or the key: nothing.
  await sql`UPDATE users SET suspended_until = now() + interval '1 day', suspended_reason = 'x' WHERE id = ${paul.id}`
  assert.equal((await json(`/topics/${other.id}/posts`, writes, { markdown: 'Hello' })).status, 403)
  await sql`UPDATE users SET suspended_until = NULL WHERE id = ${paul.id}`
  const [row] = await sql<{ id: string }[]>`SELECT id FROM api_keys WHERE user_id = ${paul.id} AND NOT can_write`
  await admin.post(`/account/keys/${row!.id}/remove`)
  assert.equal((await json('', reads)).status, 200)
  await paul.post(`/account/keys/${row!.id}/remove`)
  assert.equal((await json('', reads)).status, 401)
  await forum.permissions.set(sql, groupId('Members'), null, 'api.use', null)
  await forum.permissions.load(sql)
  assert.equal((await json('', writes)).status, 401)
})
