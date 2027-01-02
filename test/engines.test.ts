import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { ORIGIN, testForum, type TestForum } from './helpers.ts'

// What search engines and AI services get to see.

let f: TestForum
let bo: Awaited<ReturnType<TestForum['member']>>
before(async () => {
  f = await testForum()
  bo = await f.member('bo')
  await f.admin.post('/admin/sections', { name: 'Staff' })
  const [{ id }] = (await f.sql`SELECT id FROM sections WHERE slug = 'staff'`) as unknown as [{ id: string }]
  const groups = await f.sql<{ id: string }[]>`SELECT id FROM groups WHERE system IN ('guests', 'members', 'moderators')`
  await f.admin.post(`/admin/sections/${id}/permissions`, Object.fromEntries(groups.map((g) => [`${g.id}/section.view`, 'no'])))
})
after(() => f.close())

const write = async (who: typeof bo | TestForum['admin'], title: string, body = 'Text', section = 'general', tags = '') => {
  const { location, text } = await who.post(`/s/${section}/new`, { title, body, tags })
  assert.ok(location, text)
  return { path: location!, id: location!.split('/')[2]! }
}
const save = async (fields: Record<string, string>) => f.admin.post('/admin/search', { searchable: 'yes', ai: 'all', ...fields })
const dataOf = (text: string) => [...text.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]!))

test('the admin says what the forum is about', async () => {
  assert.equal((await bo.get('/admin/search')).status, 404)
  assert.equal((await save({ verifyGoogle: '<script>' })).status, 400)
  assert.equal((await save({ description: 'x'.repeat(301) })).status, 400)
  assert.equal((await save({ shareImage: 'nope.png' })).status, 400)
  assert.equal((await save({ description: 'All about\nknots & "ropes"', verifyGoogle: '<meta name="google-site-verification" content="abc_DEF-123456" />' })).status, 303)
  const home = (await f.visitor().get('/')).text
  assert.match(home, /<meta name="description" content="All about knots &amp; &quot;ropes&quot;"/)
  assert.match(home, /google-site-verification" content="abc_DEF-123456"/)
  assert.deepEqual(dataOf(home)[0], { '@context': 'https://schema.org', '@type': 'WebSite', name: 'Test forum', url: `${ORIGIN}/`, description: 'All about knots & "ropes"', inLanguage: 'en' })
  assert.doesNotMatch((await f.visitor().get('/s/general')).text, /google-site-verification/)
})

test('who may use the forum', async () => {
  const robots = async () => (await f.visitor().get('/robots.txt')).text
  const refuses = (text: string, name: string) => text.split('\n\n').some((part) => part.includes(`User-agent: ${name}\n`) && part.endsWith('Disallow: /'))
  const topic = await write(bo, 'Open to all')
  assert.ok(!refuses(await robots(), 'GPTBot'))
  await save({ ai: 'answers' })
  let text = await robots()
  assert.ok(refuses(text, 'GPTBot') && refuses(text, 'Google-Extended') && !text.includes('OAI-SearchBot'))
  assert.equal((await f.visitor().get('/llms.txt')).status, 200)
  await save({ ai: 'none' })
  text = await robots()
  assert.ok(refuses(text, 'GPTBot') && refuses(text, 'OAI-SearchBot') && !refuses(text, '*'))
  for (const path of ['/llms.txt', `${topic.path}.md`]) assert.equal((await f.visitor().get(path)).status, 404)
  assert.equal((await f.visitor().get('/')).headers.get('x-robots-tag'), null)

  await save({ searchable: '' })
  text = await robots()
  assert.ok(refuses(text, 'ClaudeBot') && refuses(text, 'PerplexityBot'))
  assert.doesNotMatch(text, /Sitemap/)
  assert.equal((await f.visitor().get(topic.path)).headers.get('x-robots-tag'), 'noindex')
  await save({})
})

test('topics as plain text hold what visitors see', async () => {
  const topic = await write(bo, 'Knots [and] ropes', 'See [this](/t/1/x) and ||the secret||')
  const secret = await write(f.admin, 'Staff only', 'Text', 'staff')
  await f.admin.post(`/t/${topic.id}/reply`, { body: 'Hidden reply' })
  await f.admin.post(`/t/${topic.id}/reply`, { body: 'Good one' })
  const [hidden] = await f.sql<{ id: string }[]>`SELECT id FROM posts WHERE topic_id = ${topic.id} AND number = 2`
  await f.admin.post(`/posts/${hidden!.id}/moderate`, { action: 'hide' })
  for (const who of [f.visitor(), f.admin]) {
    const page = await who.get(`${topic.path}.md`)
    assert.match(page.headers.get('content-type')!, /text\/markdown/)
    assert.equal(page.headers.get('link'), `<${ORIGIN}${topic.path}>; rel="canonical"`)
    assert.match(page.text, /^# Knots \\\[and\\\] ropes\n[^]*## bo, \d{4}-[^]*\[this\]\(http:\/\/forum\.test\/t\/1\/x\)[^]*## ada[^]*Good one/)
    assert.doesNotMatch(page.text, /the secret|Hidden reply/)
    assert.equal((await who.get(`${secret.path}.md`)).status, 404)
    assert.equal((await who.get(`${topic.path}.md?page=2`)).status, 404)
    const all = (await who.get('/llms.txt')).text
    assert.ok(all.includes(`${ORIGIN}${topic.path}.md`) && all.includes('/s/general'))
    assert.doesNotMatch(all, /[Ss]taff/)
  }
  const asked = await f.visitor().send(topic.path, { headers: { accept: 'text/markdown, text/html, */*' } })
  assert.match(asked.text, /^# Knots/)
  assert.match((await bo.send(topic.path, { headers: { accept: 'text/markdown' } })).text, /^<!doctype/)
  assert.match((await f.visitor().get(topic.path)).text, new RegExp(`type="text/markdown" href="${topic.path}.md"`))
})

test('data about topics, and a question with its answer', async () => {
  const topic = await write(bo, 'How do I tie it?', 'The rope slips', 'general', 'knots')
  await f.admin.post(`/t/${topic.id}/reply`, { body: 'Twice around' })
  const read = async () => dataOf((await f.visitor().get(topic.path)).text)
  const [talk, way] = await read()
  assert.equal(talk['@type'], 'DiscussionForumPosting')
  assert.deepEqual([talk.commentCount, talk.keywords, talk.isPartOf.name, talk.comment[0].text, talk.author.name], [1, 'knots', 'General', 'Twice around', 'bo'])
  assert.deepEqual(way.itemListElement.map((x: { name: string }) => x.name), ['Test forum', 'General', 'How do I tie it?'])
  await f.admin.post('/admin/extensions/answers/on')
  assert.equal((await read())[0]['@type'], 'DiscussionForumPosting')
  const [post] = await f.sql<{ id: string }[]>`SELECT id FROM posts WHERE topic_id = ${topic.id} AND number = 2`
  await bo.post(`/x/answers/${post!.id}/mark`)
  const [page] = await read()
  assert.equal(page['@type'], 'QAPage')
  assert.deepEqual([page.mainEntity.name, page.mainEntity.acceptedAnswer.text, page.mainEntity.answerCount], ['How do I tie it?', 'Twice around', 1])
  assert.equal(page.mainEntity.acceptedAnswer.url, `${ORIGIN}${topic.path}#post-2`)
  assert.deepEqual(f.errors, [])
})

test('pages with little on them stay out, and later pages have a title of their own', async () => {
  await f.member('quiet')
  const guest = f.visitor()
  const profile = (await guest.get('/u/bo')).text
  assert.match(profile, /rel="canonical" href="http:\/\/forum\.test\/u\/bo"/)
  assert.doesNotMatch(profile, /noindex/)
  assert.equal(dataOf(profile)[0]['@type'], 'ProfilePage')
  assert.match((await guest.get('/u/quiet')).text, /name="robots" content="noindex"/)
  assert.match((await guest.get('/tags/knots')).text, /name="robots" content="noindex"/)
  assert.doesNotMatch((await guest.get('/sitemap/places.xml')).text, /tags\/knots/)
  await write(bo, 'More knots', 'Text', 'general', 'knots')
  assert.doesNotMatch((await guest.get('/tags/knots')).text, /noindex/)
  assert.match((await guest.get('/sitemap/places.xml')).text, /tags\/knots/)
  const long = await write(bo, 'Long')
  for (let i = 0; i < 20; i++) await f.forum.createReply({ topicId: long.id, authorId: bo.id, body: `Reply ${i}` })
  const second = (await guest.get(`${long.path}?page=2`)).text
  assert.match(second, /<title>Long, page 2 · Test forum<\/title>/)
  assert.match(second, /text\/markdown" href="[^"]*\.md\?page=2"/)
  assert.match((await guest.get(`${long.path}.md`)).text, /Page 1 of 2[^]*\.md\?page=2\)/)
})

test('search engines hear about new and changed topics', async () => {
  const { engines } = f.forum
  const sent: any[] = []
  let status = 200
  engines.send = async (body) => (sent.push(body), status)
  await write(bo, 'Before it was on')
  await save({ indexNow: 'yes' })
  const key = f.forum.settings.all.indexNowKey
  assert.match(key, /^[0-9a-f]{32}$/)
  assert.equal((await f.visitor().get(`/${key}.txt`)).text, key)
  assert.equal((await f.visitor().get(`/${'0'.repeat(32)}.txt`)).status, 404)
  const topic = await write(bo, 'News')
  await write(f.admin, 'Staff news', 'Text', 'staff')
  await bo.post(`/t/${topic.id}/reply`, { body: 'More' })
  await engines.tell()
  await engines.tell()
  assert.deepEqual(sent, [{ host: 'forum.test', key, keyLocation: `${ORIGIN}/${key}.txt`, urlList: [`${ORIGIN}${topic.path}`] }])
  // Too busy: the same again later.
  status = 429
  await bo.post(`/t/${topic.id}/reply`, { body: 'Even more' })
  await assert.rejects(engines.tell(), /429/)
  status = 202
  await engines.tell()
  assert.equal(sent.length, 3)
  const [post] = await f.sql<{ id: string }[]>`SELECT id FROM posts WHERE topic_id = ${topic.id} AND number = 1`
  await f.admin.post(`/posts/${post!.id}/moderate`, { action: 'hide' })
  await engines.tell()
  assert.equal(sent.length, 4)
  await save({})
  assert.equal((await f.visitor().get(`/${key}.txt`)).status, 404)
})

test('pages of extensions say what they are about', async () => {
  const code = `export default (p) => p.route('GET', 'all', ({ query }) => ({ title: 'All', body: 'Here', meta: query.bad ? { image: '//evil.test/x.png' } : { description: 'Everything', path: p.url('all') + '?page=2' } }))`
  await f.admin.upload('/admin/extensions/install', zipSync({ 'phurmur.json': strToU8(JSON.stringify({ id: 'paper', name: 'Paper', version: '1.0.0', api: 1, capabilities: ['pages'] })), 'index.js': strToU8(code) }))
  await f.admin.post('/admin/extensions/paper/on')
  const page = (await f.visitor().get('/x/paper/all?utm=1&page=2')).text
  assert.match(page, /rel="canonical" href="http:\/\/forum\.test\/x\/paper\/all\?page=2"/)
  assert.match(page, /name="description" content="Everything"/)
  assert.doesNotMatch((await f.visitor().get('/x/paper/all?bad=1')).text, /evil/)
})
