import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPassword, hashPassword } from '../src/auth.ts'
import { loadConfig } from '../src/config.ts'
import { migrate } from '../src/db.ts'
import { slugify, topicPath } from '../src/forum.ts'
import { createLimiter } from '../src/limit.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { testDatabase } from './helpers.ts'

test('passwords', async () => {
  const stored = await hashPassword('hunter2 hunter2')
  assert.equal(await checkPassword('hunter2 hunter2', stored), true)
  assert.equal(await checkPassword('hunter2 hunter3', stored), false)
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

test('migrations run once, and a newer database is refused', async () => {
  const db = await testDatabase()
  try {
    const runs = await Promise.all([migrate(db.sql), migrate(db.sql)])
    assert.equal(runs.flat().filter((f) => f === '0001_init.sql').length, 1)
    await db.sql`INSERT INTO migrations (name) VALUES ('9999_future.sql')`
    await assert.rejects(migrate(db.sql), /newer Phurmur version/)
  } finally {
    await db.close()
  }
})
