import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { testForum, type TestForum } from './helpers.ts'

let f: TestForum
let bo: Awaited<ReturnType<TestForum['member']>>
before(async () => {
  f = await testForum()
  bo = await f.member('bo')
})
after(() => f.close())

const idOf = async (table: string, name: string) => (await f.sql`SELECT id FROM ${f.sql(table)} WHERE name = ${name}`)[0]!.id as string

test('only admins reach the admin pages', async () => {
  for (const path of ['', '/sections', '/groups', '/members', '/sign-in', '/mail', '/extensions']) {
    assert.equal((await bo.get(`/admin${path}`)).status, 404, path)
    assert.equal((await bo.post(`/admin${path}`, { name: 'Mine' })).status, 404, path)
    assert.equal((await f.admin.get(`/admin${path}`)).status, 200, path)
  }
  for (const path of ['/extensions/answers/on', '/extensions/install', '/groups/permissions', `/members/${bo.id}`]) {
    assert.equal((await bo.post(`/admin${path}`, { 'group-4': 'yes' })).status, 404, path)
  }
})

test('look', async () => {
  const good = { name: 'My <forum>', accent: '#FFEE00', headerLinks: 'Home | https://example.com/', footerLinks: 'Rules | /t/1' }
  assert.equal((await f.admin.post('/admin', good)).status, 303)
  const home = (await bo.get('/')).text
  assert.match(home, /My &lt;forum&gt;/)
  assert.match(home, /<a href="https:\/\/example.com\/">Home<\/a>/)
  assert.match((await bo.get('/brand.css')).text, /--accent:#ffee00;--on-accent:#000000/)
  for (const bad of [{ accent: 'red;}' }, { headerLinks: 'x | javascript:alert(1)' }, { footerLinks: 'x | //evil.test' }, { name: '' }]) {
    assert.equal((await f.admin.post('/admin', { ...good, ...bad })).status, 400, JSON.stringify(bad))
  }
})

test('sections, inside each other', async () => {
  const add = (fields: Record<string, string>) => f.admin.post('/admin/sections', fields)
  const general = await idOf('sections', 'General')
  assert.equal((await add({ name: 'Team', parent: general })).status, 303)
  assert.equal((await add({ name: 'team!' })).status, 400)
  const team = await idOf('sections', 'Team')
  assert.equal((await add({ name: 'Deeper', parent: team })).status, 400)
  assert.equal((await f.admin.post(`/admin/sections/${general}`, { name: 'General', position: '1', parent: general })).status, 400)
  assert.match((await bo.get('/s/general')).text, /href="\/s\/team"/)
  // General holds Team, so it stays.
  assert.equal((await f.admin.post(`/admin/sections/${general}/remove`)).status, 400)
  assert.equal((await f.admin.post(`/admin/sections/${team}`, { name: 'Staff', position: '5', parent: general })).status, 303)
  assert.equal((await bo.get('/s/staff')).status, 200)
})

test('a hidden section shows nowhere, and one group can still see it', async () => {
  const staff = await idOf('sections', 'Staff')
  const topic = (await f.admin.post('/s/staff/new', { title: 'Salaries', body: 'x' })).location!
  const guests = await idOf('groups', 'Guests')
  const members = await idOf('groups', 'Members')
  const moderators = await idOf('groups', 'Moderators')
  await f.admin.post('/admin/groups', { name: 'Crew' })
  const crew = await idOf('groups', 'Crew')
  await f.admin.post(`/admin/sections/${staff}/permissions`, {
    [`${guests}/section.view`]: 'no', [`${members}/section.view`]: 'no', [`${moderators}/section.view`]: 'no', [`${crew}/section.view`]: 'yes',
  })
  const visitor = f.visitor()
  assert.match((await f.admin.get('/')).text, /1 topic</)
  assert.match((await bo.get('/')).text, /0 topics</)
  for (const who of [visitor, bo]) {
    assert.doesNotMatch((await who.get('/')).text, /Staff/)
    assert.doesNotMatch((await who.get('/s/general')).text, /Staff/)
    assert.doesNotMatch((await who.get('/u/ada')).text, /Salaries/)
    for (const path of ['/s/staff', '/s/staff/new', topic]) assert.notEqual((await who.get(path)).status, 200, path)
    assert.equal((await who.post(`/t/${topic.split('/')[2]}/reply`, { body: 'x' })).status, 404)
    assert.equal((await who.post('/s/staff/new', { title: 'x', body: 'x' })).status, 404)
  }
  await f.admin.post(`/admin/members/${bo.id}`, { [`group-${crew}`]: 'yes' })
  assert.match((await bo.get(topic)).text, /Salaries/)
  // Seeing comes from Crew, writing still from Members.
  assert.equal((await bo.post(`/t/${topic.split('/')[2]}/reply`, { body: 'Hi' })).status, 303)
  await f.admin.post(`/admin/groups/${crew}/remove`)
  assert.equal((await bo.get(topic)).status, 404)
})

test('general rules, and going back to the default', async () => {
  const members = await idOf('groups', 'Members')
  const set = (value: string) => f.admin.post('/admin/groups/permissions', { [`${members}/topic.create`]: value })
  await set('no')
  assert.equal((await bo.get('/s/general/new')).status, 403)
  assert.equal((await bo.post('/s/general/new', { title: 'x', body: 'x' })).status, 403)
  await set('')
  assert.equal((await bo.get('/s/general/new')).status, 200)
})

test('the last admin stays', async () => {
  const [ada] = await f.sql`SELECT id FROM users WHERE username = 'ada'`
  assert.equal((await f.admin.post(`/admin/members/${ada!.id}`)).status, 400)
  const admins = await idOf('groups', 'Admins')
  await f.admin.post(`/admin/members/${bo.id}`, { [`group-${admins}`]: 'yes' })
  assert.equal((await bo.get('/admin')).status, 200)
  assert.equal((await f.admin.post(`/admin/members/${bo.id}`)).status, 303)
  assert.equal((await bo.get('/admin')).status, 404)
})

test('a new mail server is not sent the old password', async () => {
  const mail = { smtpHost: 'smtp.example.com', smtpPort: '587', smtpUser: 'u', mailFrom: 'forum@example.com' }
  await f.admin.post('/admin/mail', { ...mail, smtpPassword: 'hush' })
  await f.admin.post('/admin/mail', mail)
  assert.equal(f.forum.settings.all.smtpPassword, 'hush')
  assert.doesNotMatch((await f.admin.get('/admin/mail')).text, /hush/)
  await f.admin.post('/admin/mail', { ...mail, smtpHost: 'smtp.other.test' })
  assert.equal(f.forum.settings.all.smtpPassword, '')
})
