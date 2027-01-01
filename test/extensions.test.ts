import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { testForum, type TestForum } from './helpers.ts'

let f: TestForum
let bo: Awaited<ReturnType<TestForum['member']>>
before(async () => {
  f = await testForum()
  bo = await f.member('bo')
})
after(() => f.close())

const pack = (code: string, manifest: object = {}, files: Record<string, string> = {}, folder = '') => zipSync(Object.fromEntries(
  Object.entries({
    'phurmur.json': JSON.stringify({ id: 'demo', name: 'Demo', version: '1.0.0', api: 1, ...manifest }), 'index.js': code, ...files,
  }).map(([name, text]) => [folder + name, strToU8(text)]),
))
const install = (zip: Uint8Array) => f.admin.upload('/admin/extensions/install', zip)
const turn = (id: string, action: string, fields = {}) => f.admin.post(`/admin/extensions/${id}/${action}`, fields)
const newTopic = async (title: string) => (await bo.post('/s/general/new', { title, body: 'Text' })).location!
const soon = () => new Promise((resolve) => setTimeout(resolve, 100))

test('marked answers: author and moderators only, and removed without a trace', async () => {
  const topic = await newTopic('How?')
  const cy = await f.member('cy')
  const mod = await f.member('mo', 'Moderators')
  await cy.post(`/t/${topic.split('/')[2]}/reply`, { body: 'Like this' })
  const [post] = await f.sql`SELECT id FROM posts WHERE number = 2`
  assert.equal((await bo.post(`/x/answers/${post!.id}/mark`)).status, 404)
  await turn('answers', 'on')
  assert.deepEqual(f.errors, [])

  assert.match((await bo.get(topic)).text, /Mark as answer/)
  assert.doesNotMatch((await cy.get(topic)).text, /Mark as answer/)
  assert.match((await mod.get(topic)).text, /Mark as answer/)
  assert.equal((await cy.post(`/x/answers/${post!.id}/mark`)).status, 404)
  assert.equal((await f.visitor().post(`/x/answers/${post!.id}/mark`)).status, 404)
  assert.equal((await bo.post(`/x/answers/${post!.id}/mark`)).location, `${topic}#post-2`)
  const page = (await f.visitor().get(topic)).text
  assert.match(page, /Go to the answer/)
  assert.equal(page.match(/This is the answer/g)?.length, 1)
  assert.match(page, /x-assets\/answers\/1\.2\.0\/answers\.css/)
  assert.equal((await bo.get('/x-assets/answers/1.2.0/answers.css')).status, 200)
  for (const path of ['../index.js', '..%2findex.js', '%2e%2e/index.js']) {
    assert.notEqual((await bo.get(`/x-assets/answers/1.2.0/${path}`)).status, 200, path)
  }
  assert.match((await f.admin.get('/admin/groups')).text, /Mark answers in other people/)

  await turn('answers', 'settings', { sections: 'help' })
  assert.doesNotMatch((await bo.get(topic)).text, /Mark as answer/)

  assert.equal((await turn('answers', 'remove')).status, 400)
  await turn('answers', 'remove', { sure: 'yes' })
  assert.doesNotMatch((await bo.get(topic)).text, /answer/)
  assert.equal((await f.sql`SELECT 1 FROM information_schema.schemata WHERE schema_name = 'ext_answers'`).length, 0)
})

test('install, use, update and turn off without a restart', async () => {
  const code = (word: string) => `
    import { word } from './word.js'
    export default (p) => {
      p.slot('post.footer', { render: (post) => word + '<i>' })
      p.route('GET', 'hello/:name', ({ params, query, member }) => ({ title: 'Hi', body: p.html\`<p>\${params.name} \${query.q} \${member?.username}</p>\` }))
      p.route('POST', 'echo', ({ form }) => ({ json: form }))
      p.checkPost(({ body }) => body.includes('casino') ? 'No casinos here.' : body.includes('poker') ? { hold: 'Cards' } : undefined)
      p.on('topic.created', ({ topic }) => p.log('saw ' + topic.title))
    }`
  const zip = (word: string, more = {}) => pack(code(word), { capabilities: ['pages'], ...more }, { 'word.js': `export const word = '${word}'` }, 'demo-main/')
  assert.equal((await install(zip('first'))).location, '/admin/extensions/demo')
  const topic = await newTopic('Before')
  assert.doesNotMatch((await bo.get(topic)).text, /first/)
  assert.match((await f.admin.get('/admin/extensions/demo')).text, /Add pages and buttons/)
  await turn('demo', 'on')
  assert.match((await bo.get(topic)).text, /first&lt;i&gt;/)

  assert.match((await bo.get('/x/demo/hello/%3Cb%3E?q=%22')).text, /<p>&lt;b&gt; &quot; bo<\/p>/)
  assert.equal((await bo.post('/x/demo/echo', { a: '1' })).text, '{"a":"1"}')
  assert.equal((await bo.get('/x/demo/none')).status, 404)
  const refused = await bo.post('/s/general/new', { title: 'Win', body: 'best casino' })
  assert.match(refused.text, /No casinos here/)
  assert.match(refused.text, /best casino/)
  const held = (await bo.post('/s/general/new', { title: 'Cards', body: 'poker' })).location!
  assert.equal((await f.visitor().get(held)).status, 404)
  assert.match((await f.admin.get('/moderation')).text, /<p class="why">Cards/)
  await newTopic('Seen')
  await soon()
  const log = (await f.admin.get('/admin/extensions/demo')).text
  assert.match(log, /saw Seen/)
  assert.doesNotMatch(log, /saw Cards/)

  await install(zip('second', { version: '1.1.0' }))
  assert.match((await bo.get(topic)).text, /second/)
  assert.equal((await readdir(join(f.forum.config.dataDir, 'extensions/demo'))).length, 1)

  // An update that wants more waits for the admin.
  await install(zip('third', { version: '1.2.0', capabilities: ['pages', 'mail'] }))
  assert.doesNotMatch((await bo.get(topic)).text, /third/)
  assert.match((await f.admin.get('/admin/extensions')).text, /asks for more than before/)
  await turn('demo', 'on')
  assert.match((await bo.get(topic)).text, /third/)
  await turn('demo', 'off')
  assert.doesNotMatch((await bo.get(topic)).text, /third/)
})

test('a broken extension is skipped and explained', async () => {
  f.errors.length = 0
  const topic = await newTopic('Still here')
  // It fails after starting something, which must be stopped again.
  await install(pack('export default (p) => { p.onStop(() => p.log("stopped")); throw new Error("bad start") }', { version: '2.0.0' }))
  await turn('demo', 'on')
  assert.equal((await bo.get(topic)).status, 200)
  assert.match((await f.admin.get('/admin/extensions')).text, /bad start/)
  await soon()
  assert.match((await f.admin.get('/admin/extensions/demo')).text, /stopped/)

  await install(pack(`export default (p) => {
    p.slot('post.footer', { render: () => { throw new Error('bad slot') } })
    p.slot('post.footer', { render: () => 'fine' })
    p.postHtml(() => { throw new Error('bad html') })
    p.checkPost(() => { throw new Error('bad check') })
  }`, { version: '2.0.1' }))
  assert.match((await bo.get(topic)).text, /<p>Text<\/p>[\s\S]*fine/)
  assert.equal((await bo.post(`/t/${topic.split('/')[2]}/reply`, { body: 'x' })).status, 303)
  assert.deepEqual([...new Set(f.errors.map((e) => e.split(': ')[1]))].sort(), ['bad check', 'bad html', 'bad slot', 'bad start'])
  assert.equal(new Set(f.errors).size, 4)
})

test('what an extension didn’t ask for is refused', async () => {
  const tries = {
    database: 'p.sql', pages: 'p.route("GET", "a", () => null)', jobs: 'p.jobs.every(1, "a", () => {})',
    http: 'await p.fetch("https://example.com")', mail: 'await p.members.mail("1", { subject: "", text: "" })',
    'content.write': 'await p.topics.create({ sectionId: "1", memberId: null, title: "x", body: "x" })',
  }
  for (const [capability, code] of Object.entries(tries)) {
    await install(pack(`export default async (p) => { ${code} }`))
    await turn('demo', 'on')
    assert.match((await f.admin.get('/admin/extensions/demo')).text, new RegExp(`Add &quot;${capability.replace('.', '\\.')}&quot;`), capability)
  }
  const hosts = { capabilities: ['http'], hosts: ['api.example.com'] }
  for (const url of ['http://api.example.com', 'https://evil.test', 'https://api.example.com:8443']) {
    await install(pack(`export default (p) => p.fetch('${url}')`, hosts))
    await turn('demo', 'on')
    assert.match((await f.admin.get('/admin/extensions/demo')).text, /to hosts in phurmur\.json/, url)
  }
})

test('own tables, jobs, settings and secrets', async () => {
  await install(pack(`export default async (p) => {
    await p.sql\`INSERT INTO notes (text) VALUES (\${p.setting('token') + p.setting('size')})\`
    p.jobs.define('later', async ({ n }) => { await p.sql\`INSERT INTO notes (text) VALUES (\${'job ' + n})\` })
    await p.jobs.add('later', { n: 7 })
    p.jobs.every(60, 'often', async () => { await p.sql\`INSERT INTO notes (text) VALUES ('scheduled')\` })
  }`, {
    capabilities: ['database', 'jobs'],
    settings: [{ key: 'token', label: 'Token', type: 'secret' }, { key: 'size', label: 'Size', type: 'number', default: 3 }],
  }, { 'migrations/0001.sql': 'CREATE TABLE notes (text text)' }))
  await turn('demo', 'settings', { token: 'hush', size: '5' })
  assert.equal((await turn('demo', 'settings', { size: 'big' })).status, 400)
  await turn('demo', 'on')
  await f.forum.jobs.run()
  const notes = (await f.sql`SELECT text FROM ext_demo.notes ORDER BY text`).map((r) => r.text)
  assert.deepEqual(notes, ['hush5', 'job 7', 'scheduled'])
  assert.doesNotMatch(JSON.stringify(await f.sql`SELECT settings FROM extensions`), /hush/)
  assert.doesNotMatch((await f.admin.get('/admin/extensions/demo')).text, /hush/)
})

test('bad files are refused and leave nothing behind', async () => {
  const root = join(f.forum.config.dataDir, 'extensions')
  const before = await readdir(root)
  const bad: [Uint8Array, RegExp][] = [
    [strToU8('not a zip'), /not a zip file/],
    [zipSync({ 'readme.txt': strToU8('x') }), /no phurmur\.json/],
    [pack('', { id: 'other' }, { '../../evil.js': 'x' }), /isn’t allowed/],
    [pack('', { id: 'other', entry: 'main.js' }), /no main\.js/],
    [pack('', { id: 'answers' }), /comes with Phurmur/],
  ]
  for (const [zip, message] of bad) {
    const res = await install(zip)
    assert.equal(res.status, 400)
    assert.match(res.text, message)
  }
  assert.deepEqual((await readdir(root)).filter((x) => x !== 'answers'), before.filter((x) => x !== 'answers'))
})

test('blocks', async () => {
  const setHome = (main: object[]) => f.admin.post('/admin/layout/home', { layout: JSON.stringify({ main }) })
  await install(pack(`export default (p) => {
    p.block({
      slug: 'box', name: 'Box',
      schema: { fields: [{ name: 'size', label: 'Size', type: 'number', default: 2, max: 9 }, { name: 'link', label: 'Link', type: 'url' }], slots: ['inside'], variants: [{ name: 'tone', label: 'Tone', options: ['calm', 'loud'] }] },
      render: ({ size, link }, { page, member, slots }) => p.html\`<i>\${size}\${link}\${page}\${member?.username}</i>\${slots.inside}\${p.markdown('*md*')}\`,
    })
    p.block({ slug: 'bad', name: 'Bad', render: () => { throw new Error('bad block') } })
    p.block({ slug: 'plain', name: 'Plain', render: () => '<u>' })
  }`, { version: '3.0.0' }))
  await turn('demo', 'on')
  assert.equal((await setHome([
    { type: 'demo-box', data: { size: 99, link: 'javascript:x' }, variants: { tone: 'loud' }, slots: { inside: [{ type: 'heading', data: { text: 'In <it>' } }] } },
    { type: 'demo-bad' }, { type: 'demo-plain' },
  ])).status, 200)
  const { text } = await bo.get('/')
  assert.match(text, /b-demo-box v-tone-loud"><i>9homebo<\/i><div class="block b-heading[^>]*><h2>In &lt;it&gt;<\/h2><\/div><p><em>md<\/em>/)
  assert.match(text, /&lt;u&gt;/)
  assert.ok(f.errors.some((e) => e.includes('demo: bad block')))
  // The layout editor sorts blocks by category, also those that don't name one.
  const shown = JSON.parse((await f.admin.get('/admin/layout/home')).text.match(/id="data">(.*?)<\/script>/s)![1]!)
  assert.equal(shown.types['demo-plain'].category, 'Extensions')
  await turn('demo', 'off')
  assert.equal((await bo.get('/')).status, 200)
  await turn('demo', 'on')
  assert.match((await bo.get('/')).text, /<i>9homebo/)
  for (const bad of ["{ slug: 'x y', name: 'X' }", "{ slug: 'a', name: 'A', schema: { fields: [{ name: 'h', label: 'H', type: 'html' }] } }"]) {
    await install(pack(`export default (p) => p.block(${bad})`, { version: '3.0.1' }))
    assert.match((await f.admin.get('/admin/extensions/demo')).text, /Block &quot;/)
  }
  // The one that comes with Phurmur: open questions, without those that have an answer.
  await turn('answers', 'on')
  await setHome([{ type: 'answers-open', data: { limit: 30 } }])
  assert.match((await bo.get('/')).text, /Open questions[\s\S]*href="\/t\//)
  await f.admin.post('/admin/layout/home/reset')
})

test('safe mode starts without extensions', async () => {
  f.forum.config.safeMode = true
  await f.forum.ext.start()
  assert.match((await f.admin.get('/admin/extensions')).text, /safe mode/)
  assert.equal(f.forum.ext.schedules().length, 0)
  f.forum.config.safeMode = false
})

test('places, links, sections as a setting and finding members', async () => {
  const code = `export default (p) => {
    p.permission({ id: 'tend', label: 'Tend', scope: 'section', defaults: ['moderators'] })
    p.link({ place: 'admin', label: 'Garden', path: 'garden' })
    p.link({ place: 'moderation', label: 'Weeds', path: 'weeds', permission: 'tend' })
    p.slot('topic.row', { render: (topic) => 'row-' + topic.id + '-' })
    p.slot('section.header', { render: (section) => 'about-' + section.slug })
    p.slot('post.author', { render: (post) => '<b>beside-' + post.number })
    p.route('GET', 'garden', () => ({ menu: 'admin', title: 'The garden', body: 'Only admins' }))
    p.route('GET', 'weeds', async () => {
      const [topic] = await p.topics.newest({ sectionIds: p.setting('where'), limit: 1 })
      const first = (await p.posts.first([topic.id])).get(topic.id)
      const bo = await p.members.find('BO')
      return { menu: 'moderation', title: 'Weeds', body: p.html\`\${p.person(bo)}\${p.person(first)} \${p.summary(first.body, 9).text}|\${
        (await p.members.who('tend', topic.sectionId)).map((m) => m.username).join()}|\${(await p.topics.list(['999', topic.id])).length}|\${String(await p.members.can(bo.id, 'section.view', topic.sectionId))}-\${String(await p.members.can(bo.id, 'tend', topic.sectionId))}|\` }
    })
  }`
  const general = (await f.sql`SELECT id FROM sections WHERE slug = 'general'`)[0]!.id
  await install(pack(code, { id: 'places', name: 'Places', capabilities: ['pages'], settings: [{ key: 'where', label: 'Where', type: 'sections' }] }))
  await turn('places', 'on')
  const topic = await newTopic('Roses')
  await turn('places', 'settings', { [`where.${general}`]: 'yes', 'where.999': 'yes' })
  assert.deepEqual(f.errors.filter((e) => e.includes('extension places')), [])
  const moe = await f.member('moe', 'Moderators')

  const list = (await bo.get('/s/general')).text
  assert.match(list, new RegExp(`row-${topic.split('/')[2]}-`))
  assert.match(list, /about-general/)
  assert.match((await bo.get(topic)).text, /&lt;b&gt;beside-1/)
  assert.match((await f.admin.get('/admin')).text, /href="\/x\/places\/garden"/)
  assert.match((await f.admin.get('/x/places/garden')).text, /admin\.css[^]*class="admin"[^]*Only admins/)
  assert.equal((await moe.get('/x/places/garden')).status, 404)
  assert.match((await moe.get('/moderation')).text, /href="\/x\/places\/weeds"/)
  const weeds = (await moe.get('/x/places/weeds')).text
  assert.match(weeds, /href="\/u\/bo"[^]*Text\|[^|]*moe[^|]*\|1\|true-false\|/)
  assert.doesNotMatch(weeds.split('|')[1]!, /bo/)
  assert.match((await f.admin.get('/admin/extensions/places')).text, new RegExp(`name="where\\.${general}"[^>]*checked`))
  await turn('places', 'remove', { sure: 'yes' })
})

test('sections of an extension, with members of their own', async () => {
  const code = `export default (p) => {
    p.spaces.home({ label: 'Crews', path: '' })
    p.link({ place: 'menu', label: 'Crews', path: '' })
    p.route('GET', '', async ({ member }) => ({ json: { roles: member ? Object.fromEntries(await p.spaces.rolesOf(member.id)) : {}, list: await p.spaces.list() } }))
    p.route('POST', 'make', async ({ form }) => ({ json: await p.spaces.create(form) }))
    p.route('POST', 'role', async ({ form }) => { await p.spaces.setRole(form.id, form.member, form.role || null); return { json: await p.spaces.people(form.id) } })
    p.route('POST', 'change', async ({ form: { id, ...more } }) => { await p.spaces.update(id, more); return { json: {} } })
    p.route('POST', 'remove', async ({ form }) => { await p.spaces.remove(form.id); return { json: {} } })
  }`
  assert.equal((await install(pack(code, { id: 'crews', capabilities: ['pages', 'spaces'] }))).status, 303)
  await f.admin.post('/admin/extensions/crews/on')
  const [lea, kit, out, mod] = [await f.member('lea'), await f.member('kit'), await f.member('out'), await f.member('mod', 'Moderators')]
  // A group that may see and write everywhere gets in nowhere by that.
  await f.sql`INSERT INTO groups (name) VALUES ('Everywhere')`
  const [{ id: everywhere }] = await f.sql<[{ id: string }]>`SELECT id FROM groups WHERE name = 'Everywhere'`
  for (const x of ['section.view', 'topic.create']) await f.sql`INSERT INTO permissions (group_id, permission, allowed) VALUES (${everywhere}, ${x}, true)`
  await f.sql`INSERT INTO user_groups (user_id, group_id) VALUES (${out.id}, ${everywhere})`
  const send = async (path: string, form: Record<string, string>) => JSON.parse((await f.admin.post(`/x/crews/${path}`, form)).text)
  const crew = await send('make', { name: 'Night crew', view: 'people', icon: '🌙' })
  assert.equal(crew.slug, 'crews-night-crew')
  assert.equal((await send('make', { name: 'Night crew', view: 'everyone' })).slug, 'crews-night-crew-2')
  await send('role', { id: crew.id, member: lea.id, role: 'leader' })
  const people = await send('role', { id: crew.id, member: kit.id, role: 'member' })
  assert.deepEqual(people.map((x: { username: string; role: string }) => `${x.username} ${x.role}`), ['lea leader', 'kit member'])

  const path = `/s/${crew.slug}`
  for (const who of [out, f.visitor()]) assert.equal((await who.get(path)).status, 404)
  assert.match((await kit.get(path)).text, /<a href="\/x\/crews\/">Crews<\/a>/)
  const topic = (await kit.post(`${path}/new`, { title: 'Secret plan', body: 'Lantern' })).location!
  assert.equal((await out.post(`${path}/new`, { title: 'X', body: 'X' })).status, 404)
  for (const who of [out, f.visitor()]) {
    assert.equal((await who.get(topic)).status, 404)
    assert.doesNotMatch((await who.get('/search?q=lantern')).text, /Secret plan/)
    assert.doesNotMatch((await who.get('/')).text, /Secret plan|Night crew/)
  }
  assert.match((await lea.get('/unread')).text, /Secret plan/)
  // Nor in the lists of sections, for those in it either.
  for (const page of ['/sections', '/admin/layout/home']) assert.doesNotMatch((await f.admin.get(page)).text, /Night crew/)
  assert.doesNotMatch((await f.admin.get('/new')).text, /Night crew/)
  assert.match((await kit.get('/')).text, /href="\/x\/crews\/">Crews/)
  assert.doesNotMatch((await out.get('/u/kit')).text, /night.crew/i)

  // Who leads it moderates it, and nothing else, and doesn't count as staff.
  const id = topic.split('/')[2]!
  assert.equal((await lea.post(`/t/${id}/moderate`, { action: 'pin' })).status, 303)
  assert.equal((await kit.post(`/t/${id}/moderate`, { action: 'pin' })).status, 404)
  const general = (await kit.post('/s/general/new', { title: 'Open', body: 'x' })).location!.split('/')[2]!
  assert.equal((await lea.post(`/t/${general}/moderate`, { action: 'pin' })).status, 404)
  assert.match((await kit.get('/u/lea')).text, /value="yes"[^>]*>Ignore</)
  // Those who moderate the whole forum get in, but don't see it among what is new.
  assert.equal((await mod.get(topic)).status, 200)
  assert.doesNotMatch((await mod.get('/unread')).text, /Secret plan/)

  // Saving the groups of a member under Admin leaves them in it.
  await f.admin.post(`/admin/members/${kit.id}`)
  assert.equal((await kit.get(path)).status, 200)
  await send('change', { id: crew.id, name: 'Day crew', view: 'everyone' })
  assert.equal((await f.visitor().get(topic)).status, 200)
  assert.equal((await out.post(`/t/${id}/reply`, { body: 'x' })).status, 403)
  await send('change', { id: crew.id, view: 'people' })
  await send('role', { id: crew.id, member: kit.id, role: '' })
  assert.equal((await kit.get(topic)).status, 404)
  const [general2] = await f.sql`SELECT id FROM sections WHERE slug = 'general'`
  assert.equal((await f.admin.post('/x/crews/remove', { id: general2!.id })).status, 500)

  // Uninstalling keeps them for the next time.
  await f.admin.post('/admin/extensions/crews/remove', { sure: 'yes' })
  assert.match((await f.admin.get('/admin/sections')).text, /2 sections belong to extensions/)
  assert.equal((await lea.get(path)).status, 200)
  await install(pack(code, { id: 'crews', capabilities: ['pages', 'spaces'] }))
  await f.admin.post('/admin/extensions/crews/on')
  assert.equal(JSON.parse((await lea.get('/x/crews/')).text).roles[crew.id], 'leader')
  await send('remove', { id: crew.id })
  assert.equal((await lea.get(path)).status, 404)
  assert.equal((await f.sql`SELECT 1 FROM topics WHERE id = ${id}`).length, 0)
  f.errors.splice(0)
})

test('everything extensions can use is documented', async () => {
  const api = await readFile(new URL('../src/extensions/api.ts', import.meta.url), 'utf8')
  const docs = await readFile(new URL('../docs/EXTENSIONS.md', import.meta.url), 'utf8')
  const body = api.slice(api.indexOf('export type ExtensionApi'), api.indexOf('export type Setup'))
  const names = [...body.matchAll(/^ {2}(?:readonly )?(\w+)[:?]/gm)].map((m) => m[1]!)
  const events = [...api.slice(api.indexOf('type Events'), api.indexOf('type Viewer')).matchAll(/^ {2}'?([\w.]+)'?: /gm)].map((m) => m[1]!)
  assert.ok(names.length > 15 && events.length >= 7)
  for (const name of [...names, ...events]) assert.ok(docs.includes(`\`${name}`) || docs.includes(`phurmur.${name}`), `${name} is missing in docs/EXTENSIONS.md`)
})
