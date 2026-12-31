import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadConfig } from '../src/config.ts'
import { checkPassword, hashPassword, openVault } from '../src/core/crypto.ts'
import { Forum } from '../src/core/forum.ts'
import { createLimiter } from '../src/core/limit.ts'
import { renderMarkdown } from '../src/core/markdown.ts'
import { parseManifest } from '../src/extensions/manifest.ts'
import { postPath, slugify, topicPath } from '../src/forum/queries.ts'
import { testConfig, testForum } from './helpers.ts'

test('passwords', async () => {
  const stored = await hashPassword('hunter2 hunter2')
  assert.equal(await checkPassword('hunter2 hunter2', stored), true)
  assert.equal(await checkPassword('hunter2 hunter3', stored), false)
  assert.equal(await checkPassword('hunter2', null), false)
  assert.equal(await checkPassword('x', 'unknown$format'), false)
})

test('markdown is safe and starts headings at h3', () => {
  assert.doesNotMatch(renderMarkdown('<img src=x onerror=alert(1)>'), /<img/)
  assert.doesNotMatch(renderMarkdown('[x](javascript:alert(1))'), /href/)
  assert.doesNotMatch(renderMarkdown('![x](https://tracker.test/a.png)'), /<img/)
  assert.match(renderMarkdown('https://example.com'), /rel="nofollow ugc noopener"/)
  assert.match(renderMarkdown('# Hi'), /<h3>Hi<\/h3>/)
})

test('addresses', () => {
  assert.equal(slugify('  Smørbrød & Æbler! '), 'smorbrod-aebler')
  assert.equal(topicPath({ id: '7', title: '日本語' }), '/t/7/topic')
  assert.equal(postPath({ id: '7', title: 'a' }, 20), '/t/7/a#post-20')
  assert.equal(postPath({ id: '7', title: 'a' }, 21), '/t/7/a?page=2#post-21')
})

test('limiter opens again after its window', () => {
  let now = 0
  const limit = createLimiter(2, 1000, () => now)
  assert.deepEqual([1, 2, 3].map(() => limit.take('a')), [true, true, false])
  assert.equal(limit.take('b'), true)
  now = 1000
  assert.equal(limit.take('a'), true)
})

test('config mistakes are reported', () => {
  const ok = { BASE_URL: 'https://forum.example.com/', DATABASE_URL: 'postgres://x' }
  assert.equal(loadConfig(ok).origin, 'https://forum.example.com')
  assert.throws(() => loadConfig({ ...ok, BASE_URL: 'https://example.com/forum' }), /BASE_URL/)
  assert.throws(() => loadConfig({ ...ok, BASE_URL: 'forum.example.com' }), /BASE_URL/)
  assert.throws(() => loadConfig({ BASE_URL: ok.BASE_URL }), /DATABASE_URL/)
})

test('manifest mistakes are reported', () => {
  const ok = { id: 'demo', name: 'Demo', version: '1.0.0', api: 1 }
  const parse = (changes: object) => parseManifest(JSON.stringify({ ...ok, ...changes }))
  assert.equal(parse({}).entry, 'index.js')
  assert.throws(() => parse({ id: '../x' }), /"id"/)
  assert.throws(() => parse({ entry: '../x.js' }), /"entry"/)
  assert.throws(() => parse({ api: 99 }), /Upgrade Phurmur/)
  assert.throws(() => parse({ capabilities: ['everything'] }), /everything/)
  assert.throws(() => parse({ hosts: ['example.com'] }), /"http"/)
  assert.throws(() => parse({ capabilities: ['http'], hosts: ['127.0.0.1'] }), /127/)
  assert.throws(() => parseManifest('{'), /JSON/)
})

test('two copies can start together, secrets survive, and a newer database is refused', async () => {
  const { config, close } = await testConfig()
  try {
    const [a, b] = await Promise.all([Forum.open(config), Forum.open(config)])
    await a.settings.save(a.sql, { smtpPassword: 'hush', smtpHost: 'mail.test' })
    await b.settings.load(b.sql)
    assert.equal(b.settings.all.smtpPassword, 'hush')
    const [row] = await a.sql`SELECT value FROM settings WHERE key = 'smtpPassword'`
    assert.doesNotMatch(row!.value, /hush/)
    await a.sql`INSERT INTO _migrations (name) VALUES ('9999_future.sql')`
    await Promise.all([a.close(), b.close()])
    await assert.rejects(Forum.open(config), /newer version/)

    const vault = await openVault(config.dataDir)
    const sealed = vault.seal('x')
    await writeFile(join(config.dataDir, 'secret.key'), Buffer.alloc(32).toString('base64'))
    assert.equal((await openVault(config.dataDir)).open(sealed), '')
  } finally {
    await close()
  }
})

test('jobs run once, are tried again, and wait for their handler', async () => {
  const f = await testForum()
  try {
    const { jobs, sql } = f.forum
    const ran: unknown[] = []
    let fail = true
    jobs.handler = (name) => (name === 'gone' ? undefined : (data) => {
      ran.push(data)
      if (name === 'flaky' && fail) throw new Error('not yet')
    })
    await jobs.add(sql, 'plain', 1)
    await jobs.add(sql, 'gone', 2)
    await jobs.add(sql, 'flaky', 3)
    await jobs.add(sql, 'plain', 4, new Date(Date.now() + 60_000))
    await Promise.all([jobs.run(), jobs.run()])
    assert.deepEqual(ran, [1, 3])
    assert.deepEqual(f.errors, ['flaky: not yet'])
    fail = false
    await sql`UPDATE jobs SET run_at = now()`
    await jobs.run()
    assert.deepEqual(ran.slice(2).sort(), [3, 4])
    assert.deepEqual([...(await sql`SELECT name, attempts FROM jobs`)], [{ name: 'gone', attempts: 0 }])
  } finally {
    await f.close()
  }
})
