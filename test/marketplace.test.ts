import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { compareVersions } from '../src/marketplace/listing.ts'
import { readAddress } from '../src/marketplace/marketplace.ts'
import { testForum, type TestForum } from './helpers.ts'

type Release = { version: string; zip: Uint8Array; yanked?: string; more?: object }
type Package = { type: string; more?: object; releases: Release[] }

let f: TestForum
let server: Server
let base: string
let shelf: Record<string, Package>
let asked: string[]

/** Answers like lib/Api.php of gaspware/marketplace. */
before(async () => {
  server = createServer((req, res) => {
    asked.push(req.url!)
    const url = new URL(req.url!, base)
    const json = (data: unknown) => res.end(JSON.stringify(data))
    const shape = (id: string, { type, releases, more }: Package) => ({
      id, type, name: `The ${id}`, description: 'A <b>fine</b> thing', author: 'Ada', license: 'MIT', homepage: 'https://example.com/x', verified: true,
      min_api: 1, latest_version: releases.findLast((r) => !r.yanked)?.version ?? null, ...more,
    })
    const [, id] = /^\/api\/v1\/extensions\/([\w-]+)$/.exec(url.pathname) ?? []
    const [, pack, version] = /^\/download\/([\w-]+)\/(.+)\.zip$/.exec(url.pathname) ?? []
    if (url.pathname === '/api/v1/extensions') {
      const all = Object.entries(shelf).filter(([id, x]) => x.type === url.searchParams.get('type') && id.includes(url.searchParams.get('q') ?? ''))
      return json({ extensions: all.map(([id, x]) => shape(id, x)), total: all.length, limit: 100, offset: 0 })
    }
    if (id && shelf[id]) {
      return json({ ...shape(id, shelf[id]), releases: shelf[id].releases.map((r) => ({
        extension: id, version: r.version, yanked: r.yanked !== undefined, yank_reason: r.yanked ?? null, download_url: `${base}/download/${id}/${r.version}.zip`,
        sha256: createHash('sha256').update(r.zip).digest('hex'), size: r.zip.length, min_api: 1, ...r.more,
      })) })
    }
    const release = pack && shelf[pack]?.releases.find((r) => r.version === version)
    if (release) return res.end(release.zip)
    if (url.pathname === '/moved') return res.writeHead(302, { location: '/download/hello/1.0.0.zip' }).end()
    res.writeHead(404).end('{"error":"not_found"}')
  }).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  f = await testForum()
  asked = []
  shelf = {}
})
after(async () => {
  server.closeAllConnections()
  server.close()
  await f.close()
})
beforeEach(() => {
  asked = []
})

const extension = (version: string, more: object = {}, id = 'hello') => zipSync({
  'phurmur.json': strToU8(JSON.stringify({ id, name: 'Hello', version, api: 1, ...more })),
  'index.js': strToU8(`export default (p) => p.slot('profile', { render: () => 'hello from ${version}' })`),
})
const theme = (version: string) => zipSync({ 'theme.json': strToU8(JSON.stringify({ phurmurTheme: 1, id: 'night', name: 'Night', version })) })
const installedVersion = async () => (await f.forum.ext.list()).find((x) => x.manifest.id === 'hello')?.manifest.version
const get = (id = 'hello', kind = 'extension') => f.admin.post(`/admin/marketplace/${kind}/${id}`)

test('versions and addresses', () => {
  const sorted = ['0.9.9', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0', '1.0.1', '1.2.0', '1.10.0', '2.0.0-rc.1', '2.0.0']
  assert.deepEqual([...sorted].reverse().sort(compareVersions), sorted)
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.equal(readAddress('https://market.example/sub/'), 'https://market.example/sub')
  assert.equal(readAddress(''), '')
  for (const bad of ['http://market.example', 'market.example', 'https://a:b@market.example', 'https://market.example/?x', 'file:///etc']) assert.equal(readAddress(bad), null, bad)
})

test('only admins, and only an address that answers like a marketplace', async () => {
  const bo = await f.member('bo')
  assert.notEqual((await bo.get('/admin/marketplace')).status, 200)
  assert.notEqual((await bo.post('/admin/marketplace/extension/hello')).status, 303)
  const set = (address: string) => f.admin.post('/admin/marketplace/address', { address })
  assert.match((await set('http://market.example')).text, /must start with https/)
  assert.match((await set(`${base}/nothing`)).text, /doesn’t have this/)
  assert.equal((await set(`${base}/`)).status, 303)
  assert.equal(f.forum.settings.all.marketplace, base)
  assert.match((await f.admin.get('/admin/marketplace')).text, /no extensions here yet/)
})

test('find, install, approve and update an extension', async () => {
  shelf = {
    hello: { type: 'phurmur-extension', releases: [{ version: '1.0.0', zip: extension('1.0.0') }] },
    night: { type: 'phurmur-theme', releases: [{ version: '1.0.0', zip: theme('1.0.0') }] },
    other: { type: 'plugin', releases: [{ version: '1.0.0', zip: extension('1.0.0') }] },
    broken: { type: 'phurmur-extension', more: { latest_version: null }, releases: [] },
  }
  const list = (await f.admin.get('/admin/marketplace')).text
  assert.match(list, /The hello[\s\S]*A &lt;b&gt;fine[\s\S]*By Ada · MIT[\s\S]*Install 1\.0\.0/)
  assert.doesNotMatch(list, /The (night|other|broken)/)
  assert.match((await f.admin.get('/admin/marketplace?q=zzz')).text, /Nothing found/)

  assert.equal((await get()).location, '/admin/extensions/hello')
  assert.doesNotMatch((await f.admin.get('/u/ada')).text, /hello from/)
  await f.admin.post('/admin/extensions/hello/on')
  assert.match((await f.admin.get('/u/ada')).text, /hello from 1\.0\.0/)

  // A newer version, one that needs a newer Phurmur, and one that isn't finished.
  shelf.hello!.releases.push({ version: '1.1.0', zip: extension('1.1.0') }, { version: '3.0.0', zip: extension('3.0.0'), more: { min_api: 99 } }, { version: '2.0.0-beta.1', zip: extension('2.0.0-beta.1') })
  assert.equal((await f.admin.post('/admin/marketplace/check', { kind: 'extension' })).location, '/admin/extensions?looked')
  assert.match((await f.admin.get('/admin/extensions?looked')).text, /1 update is ready to install[\s\S]*Last checked/)
  assert.equal((await f.admin.post('/admin/marketplace/check', { kind: 'extension', back: 'marketplace' })).location, '/admin/marketplace?kind=extension&looked')
  assert.match((await f.admin.get('/admin/marketplace?looked')).text, /1 update is ready[\s\S]*Check for updates/)
  assert.match((await f.admin.get('/admin/themes?looked')).text, /Nothing here came from the marketplace/)
  await f.forum.marketplace.check()
  const notices = (await f.admin.get('/notifications')).text
  assert.equal(notices.match(/Hello 1\.1\.0 is ready to install/g)?.length, 1)
  for (const path of ['/admin/extensions', '/admin/extensions/hello', '/admin/marketplace']) assert.match((await f.admin.get(path)).text, /Update to 1\.1\.0/, path)
  await get()
  assert.match((await f.admin.get('/u/ada')).text, /hello from 1\.1\.0/)
  assert.doesNotMatch((await f.admin.get('/admin/extensions')).text, /Update to/)

  // An update that wants more waits.
  shelf.hello!.releases.push({ version: '1.2.0', zip: extension('1.2.0', { capabilities: ['mail'] }) })
  await get()
  assert.match((await f.admin.get('/admin/extensions/hello')).text, /asks for more than before/)
  assert.doesNotMatch((await f.admin.get('/u/ada')).text, /hello from/)
  await f.admin.post('/admin/extensions/hello/on')
})

test('withdrawn versions are pointed out and never installed', async () => {
  const last = shelf.hello!.releases.find((r) => r.version === '1.2.0')!
  last.yanked = 'It leaks addresses'
  await f.forum.marketplace.check()
  assert.match((await f.admin.get('/admin/extensions')).text, /no longer be used: It leaks addresses/)
  assert.match((await f.admin.get('/notifications')).text, /Hello 1\.2\.0 should no longer be used: It leaks addresses/)
  shelf.hello!.releases.push({ version: '1.2.1', zip: extension('1.2.1') })
  await get()
  assert.equal(await installedVersion(), '1.2.1')
  assert.doesNotMatch((await f.admin.get('/admin/extensions')).text, /no longer be used/)

  const { hello } = shelf
  delete shelf.hello
  await f.forum.marketplace.check()
  assert.match((await f.admin.get('/admin/extensions')).text, /no longer in the marketplace/)
  shelf.hello = hello!
  await f.forum.marketplace.check()
  assert.doesNotMatch((await f.admin.get('/admin/extensions')).text, /no longer in the marketplace/)
})

test('a file that isn’t the approved one is refused', async () => {
  const before = await installedVersion()
  const tries: [Partial<Release>, RegExp][] = [
    [{ more: { sha256: '0'.repeat(64) } }, /checksum is different/],
    [{ more: { sha256: '' } }, /gave no checksum/],
    [{ more: { download_url: 'https://elsewhere.test/a.zip' } }, /on another server/],
    [{ more: { download_url: 'javascript:1' } }, /on another server/],
    [{ more: { download_url: `${base}/moved` } }, /doesn’t answer/],
    [{ zip: extension('9.9.9') }, /lists hello 5\.0\.0, but the file holds hello 9\.9\.9/],
    [{ zip: extension('5.0.0', {}, 'answers') }, /but the file holds answers 5\.0\.0/],
    [{ zip: new Uint8Array(21 * 1024 * 1024) }, /too large/],
    [{ zip: strToU8('no zip') }, /not a zip file/],
  ]
  for (const [change, why] of tries) {
    shelf.hello!.releases.push({ version: '5.0.0', zip: extension('5.0.0'), ...change })
    const answer = await get()
    assert.equal(answer.status, 400)
    assert.match(answer.text, why)
    assert.equal(await installedVersion(), before)
    shelf.hello!.releases.pop()
  }
  // Something listed under another type can't be had by asking for it.
  assert.match((await get('other')).text, /doesn’t have this/)
  assert.match((await get('night')).text, /doesn’t have this/)
  assert.equal((await get('..%2f..')).status, 404)
})

test('the same id from somewhere else', async () => {
  await f.admin.upload('/admin/extensions/install', extension('1.0.0'))
  shelf.hello!.releases.push({ version: '6.0.0', zip: extension('6.0.0') })
  asked = []
  await f.forum.marketplace.check()
  assert.deepEqual(asked, [])
  assert.doesNotMatch((await f.admin.get('/admin/extensions')).text, /Update to/)
  assert.match((await f.admin.get('/admin/marketplace')).text, /You have 1\.0\.0, from somewhere else[\s\S]*Replace it/)
  assert.match((await f.admin.get('/u/ada')).text, /hello from/)
  // It may be by someone else, so it starts turned off.
  await get()
  assert.doesNotMatch((await f.admin.get('/u/ada')).text, /hello from/)
  shelf.answers = { type: 'phurmur-extension', releases: [{ version: '9.0.0', zip: extension('9.0.0', {}, 'answers') }] }
  assert.match((await get('answers')).text, /comes with Phurmur/)
})

test('themes', async () => {
  assert.match((await f.admin.get('/admin/marketplace?kind=theme')).text, /The night/)
  assert.equal((await get('night', 'theme')).location, '/admin/themes?saved')
  await f.admin.post('/admin/themes/night/use')
  shelf.night!.releases.push({ version: '1.0.1', zip: theme('1.0.1') })
  await f.admin.post('/admin/marketplace/check', { kind: 'theme' })
  assert.match((await f.admin.get('/admin/themes')).text, /Update to 1\.0\.1/)
  await get('night', 'theme')
  assert.equal((await f.forum.themes.list()).find((x) => x.active)?.theme.version, '1.0.1')
})

test('turned off it asks nobody, and a marketplace that is down breaks nothing', async () => {
  await f.forum.settings.save(f.sql, { marketplace: 'http://127.0.0.1:1' })
  const page = await f.admin.get('/admin/marketplace')
  assert.equal(page.status, 200)
  assert.match(page.text, /doesn’t answer/)
  assert.equal((await f.admin.post('/admin/marketplace/address', { address: '' })).status, 303)
  assert.doesNotMatch((await f.admin.get('/admin/extensions')).text, /Find extensions/)
  await f.forum.marketplace.check()
  assert.match((await get()).text, /turned off/)
  assert.deepEqual(asked, [])
  // The update that waited for the admin is the only thing that was reported.
  assert.deepEqual(f.errors.filter((e) => !e.includes('asks for more than before')), [])
})
