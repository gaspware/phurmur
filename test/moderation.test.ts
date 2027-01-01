import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { testForum, type TestForum } from './helpers.ts'

type Person = Awaited<ReturnType<TestForum['member']>>
let f: TestForum
let bo: Person, cy: Person, mo: Person
before(async () => {
  f = await testForum()
  bo = await f.member('bo')
  cy = await f.member('cy')
  mo = await f.member('mo', 'Moderators')
  await f.admin.post('/admin/sections', { name: 'Staff' })
  const staff = await sectionId('staff')
  const groups = await f.sql<{ id: string }[]>`SELECT id FROM groups WHERE system IN ('guests', 'members', 'moderators')`
  await f.admin.post(`/admin/sections/${staff}/permissions`, Object.fromEntries(groups.map((g) => [`${g.id}/section.view`, 'no'])))
})
after(() => f.close())

const sectionId = async (slug: string) => (await f.sql`SELECT id FROM sections WHERE slug = ${slug}`)[0]!.id as string
const write = async (who: Person | TestForum['admin'], title: string, body = 'Text', section = 'general') => {
  const { location, text } = await who.post(`/s/${section}/new`, { title, body })
  assert.ok(location, text)
  return { path: location!, id: location!.split('/')[2]!, post: await postId(location!.split('/')[2]!, 1) }
}
const postId = async (topic: string, number: number) => (await f.sql`SELECT id FROM posts WHERE topic_id = ${topic} AND number = ${number}`)[0]?.id as string
const reply = (who: Person, topic: string, body: string) => who.post(`/t/${topic}/reply`, { body })
const act = (who: Person | TestForum['admin'], post: string, action: string) => who.post(`/posts/${post}/moderate`, { action })
const settings = (more: object) => f.forum.settings.save(f.sql, more)
const heard: string[] = []

test('first posts wait, and only the author and moderators see them', async () => {
  await settings({ approveFirst: 2 })
  const { emit } = f.forum.ext
  f.forum.ext.emit = ((event: string, data: any) => void heard.push(`${event} ${data.post.body}`)) as typeof emit
  const first = await write(bo, 'My first', 'one')
  assert.match((await bo.get(first.path)).text, /Waiting for approval/)
  assert.match((await bo.get('/s/general')).text, /My first[\s\S]*Waiting for approval/)
  for (const who of [cy, f.visitor()]) {
    assert.equal((await who.get(first.path)).status, 404)
    assert.equal((await who.get(`/posts/${first.post}`)).status, 404)
    assert.doesNotMatch((await who.get('/s/general')).text, /My first/)
    assert.doesNotMatch((await who.get('/')).text, /My first/)
    assert.doesNotMatch((await who.get('/u/bo')).text, /My first/)
  }
  assert.equal((await reply(bo, first.id, 'more')).status, 403)
  assert.deepEqual(heard, [])
  const queue = await mo.get('/moderation')
  assert.match(queue.text, /Moderation \(1\)[\s\S]*My first[\s\S]*first posts/)
  assert.equal((await act(cy, first.post, 'show')).status, 404)
  assert.equal((await act(bo, first.post, 'show')).status, 404)
  await Promise.all([act(mo, first.post, 'show'), act(f.admin, first.post, 'show')])
  assert.deepEqual(heard, ['topic.created one'])
  assert.equal((await cy.get(first.path)).status, 200)

  // A waiting reply counts nowhere, and doesn't bump the topic.
  await settings({ approveFirst: 2 })
  await reply(bo, first.id, 'two')
  const second = await postId(first.id, 2)
  assert.doesNotMatch((await cy.get(first.path)).text, /two/)
  assert.match((await cy.get('/s/general')).text, /0 replies/)
  await act(mo, second, 'show')
  assert.match((await cy.get('/s/general')).text, /1 reply/)
  await reply(bo, first.id, 'three')
  assert.match((await cy.get(first.path)).text, /three/)
  assert.deepEqual(heard.slice(1), ['reply.created two', 'reply.created three'])
  // Moderators don't wait.
  await reply(mo, first.id, 'from mo')
  assert.match((await cy.get(first.path)).text, /from mo/)
  f.forum.ext.emit = emit
  await settings({ approveFirst: 0 })
})

test('spam limits: links, words and posts an hour', async () => {
  await settings({ newcomerLinks: 1, heldWords: ['Casino'] })
  const waits = async (title: string, body: string, who = cy) => {
    const { id } = await write(who, title, body)
    return (await f.sql`SELECT state FROM topics WHERE id = ${id}`)[0]!.state === 'waiting'
  }
  assert.equal(await waits('One link', 'https://a.test'), false)
  assert.equal(await waits('Two links', 'https://a.test www.b.test'), true)
  assert.equal(await waits('CASINO', 'x'), true)
  assert.equal(await waits('Casino', 'x', mo), false)
  await settings({ newcomerPerHour: 3 })
  const res = await cy.post('/s/general/new', { title: 'More', body: 'x' })
  assert.equal(res.status, 400)
  assert.match(res.text, /3 posts an hour/)
  await settings({ newcomerPerHour: 1000, heldWords: [] })
  assert.equal((await f.admin.post('/admin/moderation', { approveFirst: '1', newcomerPerHour: '0', newcomerLinks: '1' })).status, 400)
  assert.equal((await f.admin.post('/admin/moderation', { approveFirst: '0', newcomerPerHour: '900', newcomerLinks: '1', heldWords: 'a\n\nb\na' })).status, 303)
  assert.deepEqual(f.forum.settings.all.heldWords, ['a', 'b'])
  await settings({ heldWords: [] })
})

test('hiding, showing and deleting', async () => {
  const topic = await write(cy, 'Argument')
  await reply(bo, topic.id, 'rude words')
  await reply(cy, topic.id, 'calm words')
  const rude = await postId(topic.id, 2)
  await act(mo, rude, 'hide')
  for (const who of [bo, cy]) assert.doesNotMatch((await who.get(topic.path)).text, /rude/)
  assert.match((await cy.get(topic.path)).text, /id="post-3"/)
  assert.match((await cy.get('/s/general')).text, /Argument<\/a>[\s\S]*?1 reply/)
  assert.match((await mo.get(topic.path)).text, /rude[\s\S]*Show again|Show again[\s\S]*rude/)
  // The number of a hidden post isn't given out again.
  await act(mo, await postId(topic.id, 3), 'hide')
  await reply(bo, topic.id, 'sorry')
  assert.ok(await postId(topic.id, 4))
  await act(mo, rude, 'show')
  assert.match((await cy.get(topic.path)).text, /rude/)

  assert.equal((await mo.get(`/posts/${rude}/delete`)).status, 404)
  assert.equal((await mo.post(`/posts/${rude}/delete`)).status, 404)
  await f.admin.post(`/posts/${rude}/delete`)
  assert.equal(await postId(topic.id, 2), undefined)
  await act(mo, topic.post, 'hide')
  for (const who of [cy, bo, f.visitor()]) assert.equal((await who.get(topic.path)).status, 404)
  assert.equal((await reply(cy, topic.id, 'x')).status, 404)
  assert.equal((await mo.get(topic.path)).status, 200)
  assert.equal((await f.admin.post(`/posts/${topic.post}/delete`)).location, '/s/general')
  assert.match((await mo.get('/moderation/log')).text, /deleted a post in[\s\S]*Argument/)
})

test('a page where every post is hidden says so', async () => {
  const topic = await write(cy, 'Long one')
  await f.sql`INSERT INTO posts (topic_id, number, body) SELECT ${topic.id}, n, 'post ' || n FROM generate_series(2, 41) n`
  await f.sql`UPDATE topics SET last_number = 41, reply_count = 40 WHERE id = ${topic.id}`
  await f.sql`UPDATE posts SET state = 'hidden' WHERE topic_id = ${topic.id} AND number BETWEEN 21 AND 40`
  assert.match((await cy.get(`${topic.path}?page=2`)).text, /hidden by a moderator/)
  assert.match((await cy.get(`${topic.path}?page=3`)).text, /post 41/)
  await act(mo, await postId(topic.id, 41), 'hide')
  assert.equal((await cy.get(`${topic.path}?page=2`)).status, 404)
  assert.equal((await mo.get(`${topic.path}?page=3`)).status, 200)
})

test('pin, lock and move', async () => {
  const old = await write(cy, 'Rules of the house')
  await write(cy, 'Newer')
  const does = (who: Person | TestForum['admin'], fields: Record<string, string>) => who.post(`/t/${old.id}/moderate`, fields)
  for (const action of ['pin', 'lock', 'move', 'merge']) assert.equal((await does(cy, { action })).status, 404)
  await does(mo, { action: 'pin' })
  const list = (await bo.get('/s/general')).text
  const places = (text: string) => text.slice(text.indexOf('<main'))
  assert.ok(places(list).indexOf('Rules of the house') < places(list).indexOf('Newer'))
  await does(mo, { action: 'lock' })
  assert.equal((await reply(cy, old.id, 'x')).status, 403)
  assert.doesNotMatch((await cy.get(old.path)).text, /Post reply/)
  assert.equal((await reply(mo, old.id, 'closing words')).status, 303)
  await does(mo, { action: 'unlock' })
  assert.equal((await reply(cy, old.id, 'x')).status, 303)

  // A moderator can't move a topic to a section they can't see, or learn its name.
  const res = await does(mo, { action: 'move', section: await sectionId('staff') })
  assert.equal(res.status, 400)
  assert.doesNotMatch((await mo.get(old.path)).text, /Staff/)
  await does(f.admin, { action: 'move', section: await sectionId('staff') })
  for (const who of [cy, mo]) assert.equal((await who.get(old.path)).status, 404)
  assert.doesNotMatch((await mo.get('/moderation/log')).text, /moved/)
  assert.match((await f.admin.get('/moderation/log')).text, /moved[\s\S]*Staff/)
})

test('merging keeps the order, and old links lead to the new place', async () => {
  // Others than before, because nobody may post more than ten times a minute.
  const [bo, cy] = [await f.member('bo2'), await f.member('cy2')]
  const a = await write(bo, 'First question')
  const b = await write(cy, 'Same question')
  await reply(cy, a.id, 'a2')
  await reply(bo, b.id, 'b2')
  await reply(cy, a.id, 'a3')
  const a3 = await postId(a.id, 3)
  const merge = (from: string, into: string, who: Person = mo) => who.post(`/t/${from}/moderate`, { action: 'merge', into })
  assert.equal((await merge(a.id, `http://forum.test/t/${a.id}/x`)).status, 400)
  assert.equal((await merge(a.id, 'nonsense')).status, 400)
  assert.equal((await merge(a.id, `http://forum.test${b.path}?page=1#post-1`)).location, b.path)
  const posts = await f.sql`SELECT number, body FROM posts WHERE topic_id = ${b.id} ORDER BY number`
  assert.deepEqual(posts.map((p) => `${p.number} ${p.body}`), ['1 Text', '2 Text', '3 a2', '4 b2', '5 a3'])
  assert.deepEqual([...(await f.sql`SELECT author_id, reply_count, last_number FROM topics WHERE id = ${b.id}`)], [{ author_id: bo.id, reply_count: 4, last_number: 5 }])
  assert.equal((await cy.get(a.path)).location, b.path)
  assert.equal((await cy.get(`/posts/${a3}`)).location, `${b.path}#post-5`)
  assert.equal((await reply(cy, b.id, 'next')).location, `${b.path}#post-6`)
  // Merged again: the first address still works.
  const c = await write(cy, 'Third')
  await merge(b.id, c.id)
  assert.equal((await cy.get(a.path)).location, c.path)
  const hidden = await write(cy, 'Hidden')
  await act(mo, hidden.post, 'hide')
  assert.equal((await merge(c.id, hidden.id)).status, 400)
})

test('moving posts to another topic, and into a new one', async () => {
  const [bo, cy] = [await f.member('bob'), await f.member('cyd')]
  const [a, b] = [await write(cy, 'Long talk'), await write(bo, 'Other talk')]
  await reply(bo, a.id, 'about a')
  await reply(bo, a.id, 'off topic 1')
  await reply(cy, b.id, 'in b')
  await reply(cy, a.id, 'off topic 2')
  const [p2, p3, p4] = [await postId(a.id, 2), await postId(a.id, 3), await postId(a.id, 4)]
  const go = (who: Person, fields: Record<string, string>, ...ids: string[]) => who.post(`/t/${a.id}/posts`, { ...fields, ...Object.fromEntries(ids.map((x) => [`pick-${x}`, 'on'])) })
  assert.equal((await go(cy, { action: 'hide' }, p2)).status, 404)
  assert.doesNotMatch((await cy.get(`${a.path}?pick`)).text, /class="pick"/)
  assert.match((await mo.get(`${a.path}?pick`)).text, /class="pick"/)
  const general = String(await sectionId('general'))
  assert.equal((await go(mo, { action: 'split', title: 'New', section: general })).status, 400)
  assert.equal((await go(mo, { action: 'split', title: 'New', section: general }, a.post, p3)).status, 400)
  assert.equal((await go(mo, { action: 'split', title: '', section: general }, p3)).status, 400)
  assert.equal((await go(mo, { action: 'split', title: 'New', section: String(await sectionId('staff')) }, p3)).status, 400)
  assert.equal((await go(mo, { action: 'split', title: 'New', section: general }, b.post)).status, 400)

  const made = await go(mo, { action: 'split', title: 'Off topic', section: general }, p3, p4)
  assert.match(made.location!, /^\/t\/\d+\/off-topic$/)
  const id = made.location!.split('/')[2]!
  const rows = async (topic: string) => (await f.sql`SELECT number, body FROM posts WHERE topic_id = ${topic} ORDER BY number`).map((p) => `${p.number} ${p.body}`)
  assert.deepEqual(await rows(id), ['1 off topic 1', '2 off topic 2'])
  assert.deepEqual(await rows(a.id), ['1 Text', '2 about a'])
  assert.deepEqual([...(await f.sql`SELECT author_id, reply_count, last_number FROM topics WHERE id = ${id}`)], [{ author_id: bo.id, reply_count: 1, last_number: 2 }])
  assert.equal((await cy.get(`/posts/${p4}`)).location, `${made.location}#post-2`)
  assert.equal((await reply(cy, id, 'more')).location, `${made.location}#post-3`)
  // The next reply in the old topic doesn't take a number that was used.
  assert.equal((await reply(cy, a.id, 'goes on')).location, `${a.path}#post-5`)
  // Notifications about the posts go along.
  assert.equal((await f.sql`SELECT 1 FROM notifications n JOIN posts p ON p.id = n.post_id WHERE n.topic_id <> p.topic_id`).length, 0)

  // Into a topic that started later: its first post stays the first.
  assert.equal((await go(mo, { action: 'move', into: b.path }, p2)).location, b.path)
  assert.deepEqual(await rows(b.id), ['1 Text', '2 about a', '3 in b'])
  assert.equal((await go(mo, { action: 'move', into: a.path }, await postId(a.id, 5))).status, 400)
  // A hidden post can't be the start of a topic.
  const last = await postId(a.id, 5)
  await act(mo, last, 'hide')
  assert.equal((await go(mo, { action: 'split', title: 'X', section: general }, last)).status, 400)
  assert.equal((await go(mo, { action: 'show' }, last)).status, 303)
  assert.match((await cy.get(a.path)).text, /goes on/)
  assert.match((await mo.get('/moderation/log')).text, /moved posts into[\s\S]*moved posts to the new topic/)
})

test('several topics and waiting posts at once', async () => {
  const cy = await f.member('cyx')
  const [a, b, c] = [await write(cy, 'Bulk one'), await write(cy, 'Bulk two'), await write(cy, 'Bulk three')]
  const go = (who: Person, fields: Record<string, string>, ...ids: string[]) => who.post('/s/general/moderate', { ...fields, ...Object.fromEntries(ids.map((x) => [`pick-${x}`, 'on'])) })
  assert.equal((await go(cy, { action: 'lock' }, a.id)).status, 404)
  assert.match((await mo.get('/s/general?pick')).text, /class="pick"[^>]*form="picked"|form="picked"/)
  assert.doesNotMatch((await cy.get('/s/general?pick')).text, /form="picked"/)
  assert.equal((await go(mo, { action: 'lock' })).status, 400)
  assert.equal((await go(mo, { action: 'lock' }, a.id, b.id)).status, 303)
  const states = async () => (await f.sql`SELECT locked, state, section_id FROM topics WHERE id = ANY (${[a.id, b.id, c.id]}::bigint[]) ORDER BY id`)
  assert.deepEqual((await states()).map((x) => x.locked), [true, true, false])
  await go(mo, { action: 'hide' }, b.id, c.id)
  assert.deepEqual((await states()).map((x) => x.state), ['shown', 'hidden', 'hidden'])
  await go(mo, { action: 'show' }, b.id, c.id)
  assert.equal((await go(mo, { action: 'move', section: String(await sectionId('staff')) }, a.id)).status, 400)
  await f.admin.post('/admin/sections', { name: 'Elsewhere' })
  await go(mo, { action: 'move', section: String(await sectionId('elsewhere')) }, a.id, b.id)
  // What is in another section by now isn't touched from here.
  await go(mo, { action: 'hide' }, a.id)
  assert.deepEqual((await states()).map((x) => x.state), ['shown', 'shown', 'shown'])
  assert.equal(String((await states())[1]!.section_id), String(await sectionId('elsewhere')))

  await settings({ approveFirst: 9 })
  const kim = await f.member('kim')
  const [d, e] = [await write(kim, 'Waits one'), await write(kim, 'Waits two')]
  assert.match((await mo.get('/moderation')).text, /form="picked"/)
  await mo.post('/moderation/posts', { action: 'show', back: 'waiting', [`pick-${d.post}`]: 'on', [`pick-${e.post}`]: 'on' })
  for (const x of [d, e]) assert.equal((await cy.get(x.path)).status, 200)
  assert.equal((await cy.post('/moderation/posts', { action: 'hide', [`pick-${d.post}`]: 'on' })).status, 404)
  await settings({ approveFirst: 0 })
})

test('reports', async () => {
  const topic = await write(bo, 'Buy my things')
  const report = (who: Person, reason = 'This is an advert') => who.post(`/posts/${topic.post}/report`, { reason })
  assert.equal((await f.visitor().get(`/posts/${topic.post}/report`)).status, 302)
  assert.equal((await report(bo)).status, 404)
  assert.equal((await report(cy, '')).status, 400)
  await report(cy)
  await report(cy, 'Again')
  const { text } = await mo.get('/moderation/reports')
  assert.match(text, /Reports \(1\)[\s\S]*Buy my things[\s\S]*cy<\/a>: This is an advert/)
  assert.doesNotMatch(text, /Again/)
  assert.equal((await cy.get('/moderation/reports')).status, 404)
  assert.doesNotMatch((await cy.get('/')).text, /\/moderation/)
  await act(mo, topic.post, 'dismiss')
  assert.match((await mo.get('/moderation/reports')).text, /no open reports/)
  await report(cy)
  await act(mo, topic.post, 'hide')
  assert.match((await mo.get('/moderation/reports')).text, /no open reports/)
  const secret = await write(f.admin, 'Plans', 'x', 'staff')
  assert.equal((await cy.post(`/posts/${secret.post}/report`, { reason: 'x' })).status, 404)
})

test('warnings and suspensions', async () => {
  const [cy, dee] = [await f.member('cy3'), await f.member('dee')]
  const topic = await write(dee, 'Spam one')
  const other = await write(cy, 'Honest')
  await reply(dee, other.id, 'spam two')
  const warn = (who: Person | TestForum['admin'], name: string, fields: object = {}) => who.post(`/u/${name}/moderate`, { reason: 'Be nice', length: '0', ...fields })
  assert.equal((await warn(cy, 'dee')).status, 404)
  for (const name of ['ada', 'mo', 'nobody']) assert.equal((await warn(mo, name)).status, 404, name)
  assert.equal((await cy.get('/u/dee/moderate')).status, 404)
  assert.match((await mo.get('/u/ada/moderate')).text, /Admins can’t be warned/)
  await f.member('mia', 'Moderators')
  assert.equal((await warn(mo, 'mia')).status, 404)
  assert.equal((await warn(f.admin, 'mia')).status, 303)
  assert.equal((await warn(mo, 'dee', { reason: '' })).status, 400)
  assert.equal((await warn(mo, 'dee', { length: '9999' })).status, 400)

  await warn(mo, 'dee')
  assert.match((await dee.get('/')).text, /warning from the moderators/)
  assert.match((await dee.get('/account')).text, /Be nice/)
  await dee.post('/account/warnings')
  assert.doesNotMatch((await dee.get('/')).text, /warning from the moderators/)

  await warn(mo, 'dee', { length: '7', hide: 'yes', reason: 'Spam' })
  const page = (await dee.get(other.path)).text
  assert.match(page, /You are suspended[\s\S]*Reason: Spam/)
  assert.doesNotMatch(page, /Post reply|spam two/)
  assert.equal((await cy.get(topic.path)).status, 404)
  assert.match((await cy.get('/s/general')).text, /Honest<\/a>[\s\S]*?0 replies/)
  for (const path of ['/s/general/new', `/t/${other.id}/reply`, '/x/answers/1/mark', `/posts/${other.post}/report`]) {
    assert.equal((await dee.post(path, { title: 'x', body: 'x', reason: 'x' })).status, 403, path)
  }
  assert.equal((await dee.post('/account/preferences', {})).status, 200)
  await mo.post('/u/dee/unsuspend')
  assert.equal((await reply(dee, other.id, 'back')).status, 303)
  await warn(mo, 'dee', { length: 'forever' })
  assert.match((await dee.get('/')).text, /read but not write\./)
  await f.sql`UPDATE users SET suspended_until = now() - interval '1 second' WHERE id = ${dee.id}`
  assert.equal((await reply(dee, other.id, 'again')).status, 303)
  assert.match((await mo.get('/moderation/log')).text, /suspended[\s\S]*dee/)
  assert.deepEqual(f.errors, [])
})

test('programs that fill in everything don’t get an account', async () => {
  await settings({ signUp: true, smtpHost: 'mail.test', mailFrom: 'forum@example.com' })
  const res = await f.visitor().post('/sign-up', { username: 'bot', email: 'bot@example.com', password: 'correct horse battery', website: 'x' })
  assert.match(res.text, /Check your email/)
  assert.equal((await f.sql`SELECT 1 FROM users WHERE username = 'bot'`).length, 0)
})
