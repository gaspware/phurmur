import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { editorTexts } from '../src/admin/texts.ts'
import { coreBlocks } from '../src/blocks/core.tsx'
import { contrast, hardToRead, lookCss, plainLook } from '../src/themes/look.ts'
import { ORIGIN, testForum, type TestForum } from './helpers.ts'

let f: TestForum
let bo: Awaited<ReturnType<TestForum['member']>>
before(async () => {
  f = await testForum()
  bo = await f.member('bo')
})
after(() => f.close())

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const saveLayout = (page: string, layout: unknown) => f.admin.post(`/admin/layout/${page}`, { layout: JSON.stringify(layout) })
const theme = (more: object = {}) => ({ phurmurTheme: 1, id: 'dusk', name: 'Dusk', version: '1.0.0', ...more })
const pack = (manifest: object, files: Record<string, Uint8Array> = {}) => zipSync({ 'theme.json': strToU8(JSON.stringify(manifest)), ...files })
const lookForm = (more: Record<string, string> = {}) => ({ accent: '#FFEE00', mode: 'dark', corners: 'none', 'dark.text': '#ffffff', css: '', ...more })

test('the starter theme: visitors get a welcome, members don’t', async () => {
  const guest = (await f.visitor().get('/')).text
  assert.match(guest, /Welcome to Test forum/)
  assert.match(guest, /Join the conversation/)
  assert.match(guest, /href="\/s\/general"/)
  const member = (await bo.get('/')).text
  assert.doesNotMatch(member, /Welcome to|Join the conversation/)
  assert.match(member, /Online now[\s\S]*href="\/u\/bo"/)
})

test('look: colours, warnings and own CSS', async () => {
  assert.equal((await f.admin.post('/admin/look', lookForm({ css: '.x { color: red }', 'light.text': 'red;}' }))).status, 303)
  const href = /href="(\/theme\.css\?v=\w+)"/.exec((await bo.get('/')).text)![1]!
  const { text, headers } = await bo.get(href)
  assert.match(headers.get('content-type')!, /text\/css/)
  assert.match(text, /color-scheme:dark;.*--ph-accent:#ffee00;--ph-on-accent:#000000;.*--ph-radius:0;/)
  assert.match(text, /\.x \{ color: red \}/)
  assert.doesNotMatch(text, /red;\}/)
  // The admin pages keep working whatever the CSS does.
  assert.doesNotMatch((await f.admin.get('/admin/look')).text, /theme\.css/)
  await f.admin.post('/admin/look/reset')
  assert.match((await bo.get('/theme.css')).text, /--ph-accent:#0b6b6b/)
  await f.admin.post('/admin/look', lookForm())

  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21)
  assert.deepEqual(hardToRead(plainLook), [])
  assert.equal(hardToRead({ ...plainLook, light: { ...plainLook.light, text: '#cccccc' } }).length, 1)
  // The admin pages and a theme that changes nothing look the same.
  const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8')
  for (const m of lookCss(plainLook).matchAll(/--ph-(background|panel|text|quiet|line|link):light-dark\((.+?),(.+?)\)/g)) {
    assert.ok(css.includes(`--ph-${m[1]}: light-dark(${m[2]}, ${m[3]});`), m[1])
  }
})

test('drafts show only in the preview of the admin who made them', async () => {
  const layout = JSON.stringify({ above: [{ type: 'heading', data: { text: 'Secret plan' } }, { type: 'text', show: 'members', data: { text: 'For members' } }] })
  assert.equal((await f.admin.post('/admin/layout/home/draft', { layout })).status, 200)
  assert.match((await f.admin.get('/?preview=me')).text, /data-block="above\/0"><h2>Secret plan/)
  const asGuest = (await f.admin.get('/?preview=guest')).text
  assert.match(asGuest, /Sign in[\s\S]*Secret plan/)
  assert.doesNotMatch(asGuest, /For members|Sign out/)
  for (const who of [bo, f.visitor()]) assert.doesNotMatch((await who.get('/?preview=me')).text, /Secret plan|data-block/)
  assert.doesNotMatch((await f.admin.get('/')).text, /Secret plan|data-block/)
  const { text } = await f.admin.post('/admin/look/draft', lookForm({ accent: '#123456', 'dark.text': '#222222' }))
  assert.match(text, /hard to read/)
  assert.match((await f.admin.get('/admin/preview.css')).text, /#123456/)
  assert.doesNotMatch((await bo.get('/theme.css')).text, /#123456/)
  for (const path of ['/admin/preview.css', '/admin/layout/home']) assert.equal((await bo.get(path)).status, 404)
  assert.equal((await bo.post('/admin/layout/home', { layout })).status, 404)
})

test('layout: nesting, cleaning and limits', async () => {
  const res = await saveLayout('home', {
    above: [{
      type: 'columns', variants: { split: 'wide-first' }, slots: {
        first: [{ type: 'text', data: { text: '**Bold** <script>x</script>' }, variants: { style: '"><b' } }],
        second: [{ type: 'button', data: { label: 'Bad', url: 'javascript:alert(1)' } }, { type: 'button', data: { label: 'Good', url: '/s/general' } }],
        evil: [{ type: 'heading', data: { text: 'Lost' } }],
      },
    }],
    main: [{ type: 'announcement', data: { text: 'Old news', until: '2020-01-01' } }, { type: 'gone-block', data: { kept: 'yes' } }],
    nowhere: [{ type: 'heading', data: { text: 'Lost' } }],
  })
  assert.equal(res.status, 200)
  const { text } = await bo.get('/')
  assert.match(text, /b-columns v-split-wide-first/)
  assert.match(text, /<strong>Bold<\/strong> &lt;script&gt;/)
  assert.match(text, /b-text v-style-plain/)
  assert.match(text, /href="\/s\/general">Good/)
  assert.doesNotMatch(text, /Bad|javascript|Lost|Old news|gone-block/)
  // A block from an extension that is off keeps what it had.
  assert.match(JSON.stringify(f.forum.themes.layout('home')), /"kept":"yes"/)
  assert.match((await f.admin.get('/?preview=me')).text, /gone-block|Secret/)

  // The section list is gone from the front page, so the path leads to a page that always has it.
  assert.match((await bo.get('/s/general')).text, /href="\/sections">All sections/)
  assert.match((await bo.get('/sections')).text, /href="\/s\/general"/)

  let deep: object = { type: 'columns' }
  for (let i = 0; i < 6; i++) deep = { type: 'columns', slots: { first: [deep] } }
  const bad: [unknown, RegExp][] = [
    [{ above: [deep] }, /levels deep/], [{ above: Array(301).fill({ type: 'text' }) }, /at most 300/], [{ above: 'x' }, /not valid/], [{ above: [{ type: '<b>' }] }, /not valid/], [[], /not valid/],
  ]
  for (const [layout, message] of bad) {
    const { status, text } = await saveLayout('home', layout)
    assert.equal(status, 400)
    assert.match(text, message)
  }
  assert.equal((await saveLayout('constructor', {})).status, 404)
  await f.admin.post('/admin/layout/home/reset')
  assert.match((await bo.get('/s/general')).text, /href="\/">All sections/)
})

test('blocks hide what the person may not see', async () => {
  await f.admin.post('/admin/sections', { name: 'Staff' })
  const [staff] = await f.sql<{ id: string }[]>`SELECT id FROM sections WHERE slug = 'staff'`
  const groups = await f.sql<{ id: string }[]>`SELECT id FROM groups WHERE system IN ('guests', 'members')`
  await f.admin.post(`/admin/sections/${staff!.id}/permissions`, Object.fromEntries(groups.map((g) => [`${g.id}/section.view`, 'no'])))
  await f.admin.post('/s/staff/new', { title: 'Salaries', body: 'x' })
  await f.admin.post('/s/general/new', { title: 'Lunch', body: 'x' })
  await bo.post('/s/general/new', { title: 'Dinner', body: 'x' })
  const lists = ['latest-topics', 'unanswered', 'popular-topics']
  await saveLayout('home', { main: lists.map((type) => ({ type })), side: [{ type: 'latest-topics', data: { section: staff!.id } }, { type: 'new-members' }, { type: 'statistics' }] })
  const count = (text: string, word: string) => text.split(`>${word}<`).length - 1
  const mine = (await bo.get('/')).text
  assert.equal(count(mine, 'Salaries'), 0)
  assert.equal(count(mine, 'Lunch'), 3)
  // The numbers are kept for a minute, and leave out what this person can't see.
  const { now } = Date
  Date.now = () => now() + 61_000
  try {
    assert.match((await bo.get('/')).text, /<dt>Topics<\/dt><dd>2</)
    assert.match((await f.admin.get('/')).text, /<dt>Topics<\/dt><dd>3</)
  } finally {
    Date.now = now
  }
  assert.equal(count((await f.admin.get('/')).text, 'Salaries'), 4)
  // Topics with a reply aren't waiting any more.
  const [lunch] = await f.sql<{ id: string }[]>`SELECT id FROM topics WHERE title = 'Lunch'`
  await bo.post(`/t/${lunch!.id}/reply`, { body: 'Yes' })
  assert.equal(count((await bo.get('/')).text, 'Lunch'), 2)
  await f.admin.post('/admin/layout/home/reset')
})

test('people can hide that they are online', async () => {
  await bo.post('/account/preferences', {})
  assert.doesNotMatch((await f.admin.get('/')).text, /Online now[\s\S]*href="\/u\/bo">bo<\/a><\/p>/)
  const { text } = await f.admin.get('/')
  assert.doesNotMatch(text.slice(text.indexOf('Online now')), />bo</)
  await bo.post('/account/preferences', { showOnline: 'yes' })
})

test('own pages', async () => {
  const { location } = await f.admin.post('/admin/pages', { title: 'House rules', showTitle: 'yes' })
  const key = location!.split('/').at(-1)!
  assert.equal((await bo.get('/p/house-rules')).status, 404)
  assert.equal((await saveLayout(key, { main: [{ type: 'text', data: { text: 'Be *kind*' } }, { type: 'html', data: { html: '<table class="mine"></table>' } }] })).status, 200)
  const edit = `/admin/pages/${key.slice(5)}`
  await f.admin.post(edit, { title: 'House rules', slug: 'rules', published: 'yes' })
  const { text } = await bo.get('/p/rules')
  assert.match(text, /<h1 class="unseen">House rules/)
  assert.match(text, /Be <em>kind<\/em>[\s\S]*<table class="mine">/)
  assert.equal((await f.admin.post('/admin/pages', { title: 'Rules' })).status, 400)
  assert.equal((await f.admin.post(`${edit}/remove`)).status, 400)
  await f.admin.post(`${edit}/remove`, { sure: 'yes' })
  assert.equal((await bo.get('/p/rules')).status, 404)
})

test('images: checked by content, and kept while in use', async () => {
  assert.equal((await f.admin.upload('/admin/images', strToU8('<html><script>'), 'photo.png')).status, 400)
  assert.equal((await bo.upload('/admin/images', PNG, 'a.png')).status, 404)
  assert.equal((await f.admin.upload('/admin/images', PNG, 'dot.png')).status, 303)
  await f.admin.upload('/admin/images', strToU8('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'logo.svg')
  const files = await f.forum.images.list()
  const png = files.find((i) => i.name === 'dot.png')!.file
  const svg = files.find((i) => i.name === 'logo.svg')!.file
  const res = await f.visitor().get(`/images/${svg}`)
  assert.equal(res.headers.get('content-type'), 'image/svg+xml')
  assert.match(res.headers.get('content-security-policy')!, /default-src 'none'.*sandbox/)
  for (const path of ['/images/..%2Fsecret.key', '/images/x.png', '/theme-files/starter/1.0.0/theme.json', '/theme-files/starter/1.0.0/files/..%2f..%2fx.css']) {
    assert.equal((await f.visitor().get(path)).status, 404, path)
  }
  await f.admin.post('/admin', { name: 'Test forum', logo: png })
  assert.match((await bo.get('/')).text, new RegExp(`src="/images/${png}"`))
  assert.equal((await f.admin.post(`/admin/images/${png}/remove`)).status, 400)
  assert.equal((await f.admin.post(`/admin/images/${svg}/remove`)).status, 303)
  await f.admin.post('/admin', { name: 'Test forum', logo: '' })
})

test('a theme: install, use, update and remove, keeping changes', async () => {
  const files = { 'files/dusk.css': strToU8('.dusk{}'), 'files/f.woff2': strToU8('font') }
  const manifest = theme({
    look: { accent: '#112233', text: 'theme-dusk-sans' }, stylesheets: ['files/dusk.css'],
    fonts: [{ name: 'Dusk Sans', files: [{ file: 'files/f.woff2', weight: 400 }] }],
    variants: { banner: [{ name: 'style', label: 'Style', options: [{ value: 'wave', label: 'Wave' }] }] },
    layouts: { home: { above: [{ type: 'banner', variants: { style: 'wave' } }], main: [{ type: 'sections' }] } },
  })
  assert.equal((await f.admin.upload('/admin/themes/install', pack(manifest, files))).status, 303)
  assert.doesNotMatch((await bo.get('/')).text, /dusk/)
  await f.admin.post('/admin/themes/dusk/use')
  const { text } = await bo.get('/')
  assert.match(text, /b-banner v-style-wave/)
  const css = (await bo.get('/theme.css')).text
  assert.match(css, /--ph-accent:#112233.*--ph-font:"Dusk Sans"/)
  assert.equal((await bo.get(/url\("(.+?)"\)/.exec(css)![1]!)).headers.get('content-type'), 'font/woff2')
  assert.equal((await bo.get(/href="(\/theme-files\/[^"]+dusk\.css)"/.exec(text)![1]!)).text, '.dusk{}')
  assert.match((await f.admin.get('/admin/layout/home')).text, /"value":"wave"/)

  await saveLayout('section', { above: [{ type: 'heading', data: { text: 'Mine' } }] })
  assert.equal((await f.admin.upload('/admin/themes/install', pack({ ...manifest, version: '1.1.0', look: { accent: '#445566' } }, files))).status, 303)
  assert.match((await bo.get('/theme.css')).text, /#445566/)
  assert.match((await bo.get('/s/general')).text, /Mine/)
  assert.equal((await readdir(join(f.forum.config.dataDir, 'themes/dusk'))).length, 1)

  assert.equal((await f.admin.post('/admin/themes/dusk/remove')).status, 400)
  await f.admin.post('/admin/themes/starter/use')
  assert.doesNotMatch((await bo.get('/s/general')).text, /Mine/)
  assert.match((await bo.get('/theme.css')).text, /#ffee00/)
  assert.equal((await f.admin.post('/admin/themes/dusk/remove')).status, 303)
  assert.equal((await f.admin.post('/admin/themes/dusk/use')).status, 400)
})

test('a design saved as a theme works on another forum', async () => {
  await f.admin.upload('/admin/images', PNG, 'dot.png')
  const png = (await f.forum.images.list())[0]!.file
  const [general] = await f.sql<{ id: string }[]>`SELECT id FROM sections WHERE slug = 'general'`
  await saveLayout('home', { main: [
    { type: 'cards', slots: { cards: [{ type: 'card', data: { title: 'Hi', image: png } }, { type: 'html', data: { html: '<b>x</b>' } }] } },
    { type: 'latest-topics', data: { section: general!.id, title: 'Fresh' } },
  ] })
  await f.admin.post('/admin/look', lookForm({ css: '.own{}' }))
  assert.equal((await f.admin.post('/admin/themes/export', { name: 'Starter', version: '1.0.0' })).status, 400)
  const zip = await f.forum.themes.export({ id: 'ours', name: 'Ours', version: '1.0.0', description: '' })
  const files = unzipSync(zip)
  assert.deepEqual(Object.keys(files).sort(), ['files/own.css', `images/${png}`, 'theme.json'])
  assert.doesNotMatch(strFromU8(files['theme.json']!), /"section": "|"html"/)
  const other = await testForum()
  try {
    assert.equal((await other.admin.upload('/admin/themes/install', zip)).status, 303)
    await other.admin.post('/admin/themes/ours/use')
    const { text } = await other.visitor().get('/')
    assert.match(text, new RegExp(`/images/${png}[\\s\\S]*Hi`))
    assert.match(text, /own\.css/)
    assert.equal((await other.visitor().get(`/images/${png}`)).status, 200)
    assert.match((await other.visitor().get('/theme.css')).text, /#ffee00/)
  } finally {
    await other.close()
  }
})

test('themes that aren’t right are refused', async () => {
  const bad: [Uint8Array, RegExp][] = [
    [strToU8('x'), /not a zip/],
    [zipSync({ 'a.txt': strToU8('x') }), /no theme\.json/],
    [pack(theme({ id: 'starter' })), /comes with Phurmur/],
    [pack(theme(), { 'files/x.js': strToU8('x') }), /can’t hold this file/],
    [pack(theme(), { 'index.html': strToU8('x') }), /can’t hold this file/],
    [pack(theme({ stylesheets: ['files/none.css'] })), /no files\/none\.css/],
    [pack(theme({ stylesheets: ['https://evil.test/x.css'] })), /must list \.css files/],
    [pack(theme({ phurmurTheme: 9 })), /Upgrade Phurmur/],
    [pack(theme({ fonts: [{ name: 'x";}', files: [{ file: 'files/f.woff2' }] }] })), /each font/],
    [pack(theme({ layouts: { home: { main: [{ type: 'columns', slots: { first: [{ type: 'html' }] } }] } } })), /HTML blocks/],
    [pack(theme(), { [`images/${'0'.repeat(32)}.png`]: PNG }), /isn’t the image/],
  ]
  for (const [zip, message] of bad) {
    const res = await f.admin.upload('/admin/themes/install', zip)
    assert.equal(res.status, 400)
    assert.match(res.text, message)
  }
})

test('everything in the editors and docs is there', async () => {
  const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
  const texts = editorTexts()
  for (const name of ['preview', 'layout-editor', 'look-editor']) {
    for (const m of (await read(`public/${name}.js`)).matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) assert.ok(m[1]! in texts, `${m[1]} is missing in texts.ts`)
  }
  const docs = await read('docs/THEMES.md')
  for (const b of coreBlocks(f.forum)) assert.ok(docs.includes(`\`${b.slug}\``), `${b.slug} is missing in docs/THEMES.md`)
  for (const m of lookCss(plainLook).matchAll(/--ph-[a-z-]+(?=:)/g)) assert.ok(docs.includes(`\`${m[0]}\``), `${m[0]} is missing in docs/THEMES.md`)
  assert.deepEqual(f.errors, [])
})

test('a bar and footer shared with other sites', async () => {
  const links = `Shop | https://shop.example.com\nnot a link\nBad | javascript:alert(1)\nForum | ${ORIGIN}/`
  const site = {
    top: [{ type: 'site-bar', data: { name: 'Example', url: 'https://example.com', links } }],
    header: [{ type: 'brand' }],
    bottom: [{ type: 'site-footer', data: { name: 'Example', text: 'All of **us**.' }, slots: { lists: [{ type: 'link-list', data: { title: 'Sites', links } }] } }],
  }
  const before = (await bo.get('/')).text
  assert.doesNotMatch(before, /site-top|site-bottom/)
  assert.equal((await saveLayout('site', site)).status, 200)
  const { text } = await bo.get('/')
  assert.match(text, /class="site-top">[\s\S]*class="site-name" href="https:\/\/example.com">Example[\s\S]*<header class="bar">/)
  assert.match(text, /<nav id="site-links" popover="auto" aria-label="Example"><a href="https:\/\/shop.example.com">Shop<\/a><a href="[^"]+" aria-current="true">Forum<\/a><\/nav>/)
  assert.match(text, /<\/footer><div class="site-bottom">[\s\S]*<strong>us<\/strong>[\s\S]*<nav aria-label="Sites"><h2>Sites<\/h2>/)
  assert.doesNotMatch(text, /javascript:alert|not a link/)
  // The admin pages stay free of it.
  assert.doesNotMatch((await f.admin.get('/admin')).text, /site-top|site-bottom/)
})
