import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { ORIGIN, PASSWORD, testForum, type TestForum } from './helpers.ts'

// Following places and people, keeping spammers out, and changing who you are.

type Person = Awaited<ReturnType<TestForum['member']>>
let f: TestForum
let bo: Person, cy: Person, mo: Person
before(async () => {
  f = await testForum()
  ;[bo, cy, mo] = [await f.member('bo'), await f.member('cy'), await f.member('mo', 'Moderators')]
  await f.admin.post('/admin/sections', { name: 'Staff' })
  const groups = await f.sql<{ id: string }[]>`SELECT id FROM groups WHERE system IN ('guests', 'members', 'moderators')`
  await f.admin.post(`/admin/sections/${await sectionId('staff')}/permissions`, Object.fromEntries(groups.map((g) => [`${g.id}/section.view`, 'no'])))
  await f.forum.settings.save(f.sql, { smtpHost: 'mail.test', mailFrom: 'forum@example.com', signUp: true })
  await f.sql`DELETE FROM jobs`
})
after(() => f.close())

const sectionId = async (slug: string) => (await f.sql`SELECT id FROM sections WHERE slug = ${slug}`)[0]!.id as string
const write = async (who: Person | TestForum['admin'], title: string, more: Record<string, string> = {}, section = 'general') => {
  const { location, text } = await who.post(`/s/${section}/new`, { title, body: 'Text', ...more })
  assert.ok(location, text)
  const id = location!.split('/')[2]!
  return { path: location!, id, post: (await f.sql`SELECT id FROM posts WHERE topic_id = ${id} AND number = 1`)[0]!.id as string }
}
const notices = async (who: Person) => [...(await who.get('/notifications')).text.matchAll(/<a href="\/notifications\/\d+">(.*?)<\/a>/g)].map((m) => m[1]!)
const mails = async () => {
  await f.sql`UPDATE jobs SET run_at = now() WHERE name = 'notices'`
  const handler = f.forum.jobs.handler
  f.forum.jobs.handler = (name) => (name === 'mail' ? undefined : handler(name))
  await f.forum.jobs.run()
  f.forum.jobs.handler = handler
  const sent = await f.outbox()
  await f.sql`DELETE FROM jobs`
  return sent
}
const local = (text: string) => new RegExp(`${ORIGIN}(/\\S+)`).exec(text)![1]!

test('following a section, a tag and a member', async () => {
  const general = await sectionId('general')
  const staff = await sectionId('staff')
  assert.equal((await f.visitor().post(`/follow/section/${general}`, { follow: 'yes' })).status, 404)
  assert.equal((await bo.post(`/follow/section/${staff}`, { follow: 'yes' })).status, 404)
  assert.equal((await bo.post(`/follow/member/${bo.id}`, { follow: 'yes' })).status, 404)
  assert.match((await bo.get('/s/general')).text, /value="yes"[^>]*>.*?Follow</)
  assert.equal((await bo.post(`/follow/section/${general}`, { follow: 'yes' })).location, '/s/general')
  assert.match((await bo.get('/s/general')).text, /Stop following/)
  await write(cy, 'First', { tags: 'boats' })
  const [{ id: tag }] = await f.sql<[{ id: string }]>`SELECT id FROM tags WHERE slug = 'boats'`
  assert.equal((await bo.post(`/follow/tag/${tag}`, { follow: 'yes' })).location, '/tags/boats')
  assert.equal((await bo.post(`/follow/member/${cy.id}`, { follow: 'yes' })).location, '/u/cy')
  assert.match((await bo.get('/following')).text, /General[\s\S]*boats[\s\S]*cy/)
  // Three reasons, one notification. A mention counts for more, and your own topics don't.
  await write(cy, 'Second', { tags: 'boats' })
  await write(cy, 'Third', { body: 'Hi @bo' })
  await write(bo, 'Mine')
  assert.deepEqual(await notices(bo), ['cy mentioned you in “Third”', 'cy started “Second”', 'cy started “First”'])
  const mail = (await mails()).find((m) => m.subject.includes('Second'))!
  assert.match(mail.text, /because you follow the section, the tag or the member/)

  // The link in the email stops one of them at a time.
  const stop = mail.unsubscribe!.replace(ORIGIN, '')
  assert.match((await f.visitor().get(stop)).text, /Stop these messages/)
  assert.equal((await f.visitor().post(stop, {}, { origin: '' })).status, 200)
  assert.doesNotMatch((await bo.get('/s/general')).text, /Stop following/)
  await bo.post(`/follow/member/${cy.id}`, { follow: 'no' })
  await write(cy, 'Without')
  await write(cy, 'With', { tags: 'boats' })
  assert.deepEqual((await notices(bo)).slice(0, 2), ['cy started “With”', 'cy mentioned you in “Third”'])

  // Sections inside count too. What someone may not see is never told, also when they could follow it before.
  await f.admin.post('/admin/sections', { name: 'Inside', parent: general, parentId: general })
  await f.sql`UPDATE sections SET parent_id = ${general} WHERE slug = 'inside'`
  await f.forum.permissions.load(f.sql)
  await bo.post(`/follow/section/${general}`, { follow: 'yes' })
  await write(cy, 'Deeper', {}, 'inside')
  assert.equal((await notices(bo))[0], 'cy started “Deeper”')
  await f.sql`INSERT INTO watches (user_id, section_id) VALUES (${bo.id}, ${staff})`
  await write(f.admin, 'Secret', {}, 'staff')
  assert.equal((await notices(bo))[0], 'cy started “Deeper”')
  assert.doesNotMatch((await bo.get('/following')).text, /Staff/)

  // Not about waiting topics until they are approved.
  await f.forum.settings.save(f.sql, { approveFirst: 1 })
  const waiting = await write(await f.member('new'), 'Waiting')
  assert.ok(!(await notices(bo)).includes('new started “Waiting”'))
  await mo.post(`/posts/${waiting.post}/moderate`, { action: 'show' })
  assert.equal((await notices(bo))[0], 'new started “Waiting”')
  await f.forum.settings.save(f.sql, { approveFirst: 0 })
  await bo.post('/account/preferences', { emailAbout: 'mentions' })
  await mails()
  await write(cy, 'Quiet')
  assert.ok(!(await mails()).some((m) => m.to.startsWith('bo@')))
})

test('a question, blocked domains and the list of spammers', async () => {
  const sign = (name: string, more: Record<string, string> = {}) => f.visitor().post('/sign-up', { username: name, email: `${name}@example.com`, password: PASSWORD, ...more })
  const save = (more: Record<string, string>) => f.admin.post('/admin/moderation', { approveFirst: '0', newcomerPerHour: '1000', newcomerLinks: '1', renames: 'yes', ...more })
  assert.equal((await save({ questions: 'No answer here' })).status, 400)
  assert.equal((await save({ questions: 'What do we sail? | A boat | boats', blockedDomains: '@Bad.test\n*.worse.test' })).status, 303)
  assert.match((await f.visitor().get('/sign-up')).text, /What do we sail\?/)
  assert.match((await sign('sam1')).text, /isn’t right/)
  assert.match((await sign('sam1', { question: '0', answer: 'a car' })).text, /isn’t right/)
  assert.match((await sign('sam1', { question: '7', answer: '' })).text, /isn’t right/)
  assert.match((await sign('sam1', { question: '0', answer: ' a BOAT. ' })).text, /Check your email/)
  const right = { question: '0', answer: 'boats' }
  assert.match((await sign('sam2', { ...right, email: 'x@mail.bad.test' })).text, /can’t be used here/)
  assert.match((await sign('sam2', { ...right, email: 'x@worse.test' })).text, /can’t be used here/)
  assert.match((await sign('sam2', { ...right, email: 'x@notbad.test' })).text, /Check your email/)
  await save({ checkSpammers: 'yes' })
  const asked: Record<string, string>[] = []
  let answer: Record<string, unknown> | null = { success: 1, ip: { appears: 1, confidence: 20 }, emailHash: { appears: 0 } }
  f.forum.spam.ask = async (query) => {
    asked.push(query)
    if (!answer) throw new Error('no answer')
    return answer
  }
  assert.match((await sign('sam3')).text, /Check your email/)
  // Only a hash leaves the forum, and no address of a private network.
  assert.deepEqual(Object.keys(asked[0]!), ['emailhash'])
  assert.match(asked[0]!.emailhash!, /^[0-9a-f]{32}$/)
  answer = { success: 1, emailHash: { appears: 1, confidence: 5 } }
  assert.match((await sign('sam4')).text, /can’t be used here/)
  answer = { success: 1, ip: { appears: 1, confidence: 90 } }
  assert.match((await sign('sam4')).text, /can’t be used here/)
  answer = null
  assert.match((await sign('sam4')).text, /Check your email/)
  assert.equal(f.errors.splice(0).length, 1)
  await save({})
})

test('removing a spammer in one step', async () => {
  const eve = await f.member('eve')
  const spam = await write(eve, 'Cheap pills')
  await cy.post(`/t/${spam.id}/reply`, { body: 'Go away' })
  const good = await write(cy, 'Talk')
  await eve.post(`/t/${good.id}/reply`, { body: 'Cheap pills here' })
  await eve.post('/messages/new', { to: 'cy', body: 'Cheap pills for you' })
  assert.equal((await cy.get('/u/eve/spammer')).status, 404)
  assert.equal((await mo.post('/u/ada/spammer')).status, 404)
  assert.match((await mo.get('/u/eve/spammer')).text, /Topics: 1\. Replies: 1\. Private messages: 1\./)
  // Only admins can delete.
  assert.equal((await mo.post('/u/eve/spammer', { delete: 'yes' })).status, 200)
  assert.ok((await f.sql`SELECT 1 FROM users WHERE username = 'eve'`).length)
  assert.equal((await cy.get(spam.path)).status, 404)
  assert.doesNotMatch((await cy.get(good.path)).text, /pills/)
  assert.equal((await f.sql`SELECT 1 FROM messages WHERE author_id = ${eve.id}`).length, 0)
  assert.equal((await eve.post(`/t/${good.id}/reply`, { body: 'More' })).status, 403)
  assert.match((await mo.get('/moderation/log')).text, /removed as a spammer: <a[^>]*>eve/)

  assert.equal((await f.admin.post('/u/eve/spammer', { delete: 'yes' })).status, 200)
  assert.equal((await f.sql`SELECT 1 FROM users WHERE username = 'eve'`).length, 0)
  assert.equal((await f.sql`SELECT 1 FROM topics WHERE id = ${spam.id}`).length, 0)
  const again = { username: 'eve2', password: PASSWORD }
  assert.match((await f.visitor().post('/sign-up', { ...again, email: 'Eve+2@example.com' })).text, /can’t be used here/)
  assert.doesNotMatch((await f.admin.get('/moderation/log')).text, />eve</)
})

test('changing the username', async () => {
  const [dan, cy] = [await f.member('dan'), await f.member('cyrus')]
  const topic = await write(cy, 'About dan', { body: 'Ask @dan' })
  assert.equal((await dan.post('/account/username', { username: 'CYRUS' })).status, 400)
  assert.equal((await dan.post('/account/username', { username: 'a b' })).status, 400)
  assert.equal((await dan.post('/account/username', { username: 'daniel' })).status, 303)
  assert.match((await dan.get('/account')).text, /Signed in as daniel/)
  // The old name still leads to them, and nobody else gets it.
  assert.equal((await cy.get('/u/Dan')).location, '/u/daniel')
  assert.match((await cy.get(topic.path)).text, /<a[^>]*href="\/u\/dan"[^>]*>@dan<\/a>/)
  await write(cy, 'Again', { body: 'Hi @DAN' })
  assert.ok((await notices(dan)).includes('cyrus mentioned you in “Again”'))
  assert.match((await f.visitor().post('/sign-up', { username: 'Dan', email: 'dan2@example.com', password: PASSWORD })).text, /taken/)
  assert.match((await f.admin.post(`/admin/members/${cy.id}/identity`, { username: 'dan', email: 'cyrus@example.com' })).text, /taken/)
  // Not again for a while, except by an admin.
  assert.match((await dan.get('/account/username')).text, /recently/)
  assert.equal((await dan.post('/account/username', { username: 'danny' })).status, 404)
  assert.equal((await f.admin.post(`/admin/members/${dan.id}/identity`, { username: 'dan', email: 'dan@example.com' })).status, 303)
  assert.equal((await cy.get('/u/daniel')).location, '/u/dan')
  assert.match((await mo.get('/moderation/log')).text, /daniel → dan/)
  await f.forum.settings.save(f.sql, { renames: false })
  assert.equal((await cy.post('/account/username', { username: 'cyrus9' })).status, 404)
  await f.forum.settings.save(f.sql, { renames: true })
})

test('changing the email address', async () => {
  const gus = await f.member('gus')
  await f.sql`DELETE FROM jobs`
  assert.equal((await gus.post('/account/email', { email: 'cy@example.com' })).status, 200)
  assert.match((await mails())[0]!.text, /belongs to yours/)
  const ask = await gus.post('/account/email', { email: 'gus@new.test' })
  const [first] = await mails()
  assert.equal(first!.to, 'gus@new.test')
  assert.match(ask.text, /gus@new\.test/)
  const v = f.visitor()
  const link = local(first!.text)
  assert.match((await v.get(link)).text, /Use gus@new\.test from now on/)
  assert.ok((await f.sql`SELECT 1 FROM users WHERE email = 'gus@example.com'`).length)
  assert.equal((await v.post(link)).status, 200)
  assert.ok((await f.sql`SELECT 1 FROM users WHERE email = 'gus@new.test'`).length)
  assert.equal((await v.post(link)).status, 404)
  // The old address hears about it.
  assert.deepEqual((await mails()).map((m) => m.to), ['gus@example.com'])
  // Someone at an open computer has to show who they are first.
  await f.sql`UPDATE sessions SET proved_at = now() - interval '1 hour' WHERE user_id = ${gus.id}`
  assert.equal((await gus.get('/account/email')).location, '/account/prove?next=/account/email')
  assert.equal((await gus.post('/account/email', { email: 'x@new.test' })).location, '/account/prove?next=/account/email')
  assert.equal((await gus.post('/account/prove?next=/account/email', { password: PASSWORD })).location, '/account/email')
  // Taken in the meantime.
  await gus.post('/account/email', { email: 'late@new.test' })
  const late = local((await mails())[0]!.text)
  await f.admin.post(`/admin/members/${cy.id}/identity`, { username: 'cy', email: 'late@new.test' })
  assert.equal((await gus.post(late)).status, 404)
  assert.deepEqual(f.errors, [])
})
