import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { gunzipSync, gzipSync, strFromU8, unzipSync } from 'fflate'
import { Forum } from '../src/core/forum.ts'
import { connect } from '../src/db/client.ts'
import { version } from '../src/web/version.ts'
import { PASSWORD, SETUP_CODE, testConfig, testForum, type TestForum } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

describe('backups', () => {
  let t: TestForum
  before(async () => (t = await testForum()))
  after(() => t.close())

  test('a whole forum moves to a new server', async () => {
    const { forum, sql, admin } = t
    const wilma = await t.member('wilma')
    const image = await forum.uploads.add(wilma.id, PNG)
    const [section] = await sql<{ id: string }[]>`SELECT id FROM sections LIMIT 1`
    const odd = `Tab\there, back\\slash, “quotes”, \\N and 😀\n\n![](/uploads/${image})`
    const made = await wilma.post(`/s/general/new`, { title: 'Will it survive?', body: odd })
    assert.equal(made.status, 303, made.text)
    await forum.settings.save(sql, { smtpPassword: 'secret', tagline: 'Hello' } as any)

    assert.equal((await wilma.get('/admin/system')).status, 404)
    assert.equal((await wilma.post('/admin/system/backup')).status, 404)
    await admin.post('/admin/system/backup')
    const [backup] = await forum.backups.list()
    assert.equal(backup?.kind, 'manual')
    assert.match((await admin.get('/admin/system')).text, new RegExp(backup!.file))
    const path = forum.backups.path(backup!.file)!
    const file = await readFile(path)

    // To an empty server, through the setup page.
    const other = await testForum({ setUp: false })
    try {
      const v = other.visitor()
      const wrong = await v.upload('/setup/restore', file, 'b.tar.gz', 'file', { code: 'wrong' })
      assert.equal(wrong.status, 400)
      assert.deepEqual(await other.forum.backups.list(), [])
      let restarts = 0
      other.forum.restart = () => void restarts++
      const res = await v.upload('/setup/restore', file, 'b.tar.gz', 'file', { code: SETUP_CODE })
      assert.equal(res.status, 200, res.text)
      await new Promise((resolve) => setTimeout(resolve, 600))
      assert.equal(restarts, 1)

      const again = await Forum.open(other.forum.config)
      try {
        const [post] = await again.sql<{ body: string }[]>`SELECT body FROM posts ORDER BY id DESC LIMIT 1`
        assert.equal(post!.body, odd)
        assert.equal(again.settings.all.smtpPassword, 'secret')
        assert.ok(await again.uploads.read(image))
        assert.equal((await again.sql`SELECT 1 FROM sessions`).length, 0)
        // New rows get new numbers, references work again, and search is as it was.
        const [next] = await again.sql<{ id: string }[]>`INSERT INTO topics (section_id, title) VALUES (${section!.id}, 'Next') RETURNING id`
        assert.ok(BigInt(next!.id) > 1n)
        await assert.rejects(async () => again.sql`INSERT INTO topics (section_id, title) VALUES (999999, 'Nowhere')`)
        assert.equal((await again.sql`SELECT 1 FROM posts WHERE search @@ to_tsquery('simple', 'survive')`).length, 1)
        // The admins hear about it once.
        assert.equal((await again.sql`SELECT 1 FROM notifications WHERE path = '/admin/system'`).length, 1)
      } finally {
        await again.close()
      }
    } finally {
      await other.close()
    }
  })

  test('an extension’s own tables are in the backup', async () => {
    const { forum, sql, admin } = t
    await forum.ext.enable('reactions')
    const [post] = await sql<{ id: string }[]>`SELECT id FROM posts LIMIT 1`
    const [ada] = await sql<{ id: string }[]>`SELECT id FROM users WHERE username = 'ada'`
    await sql`INSERT INTO ext_reactions.reactions (post_id, user_id, emoji) VALUES (${post!.id}, ${ada!.id}, '👍')`
    const file = await forum.backups.create(sql, 'manual')
    await sql`DELETE FROM ext_reactions.reactions`
    await sql`UPDATE posts SET body = 'Changed afterwards'`

    const page = `/admin/system/backups/${file}/restore`
    assert.equal((await admin.post(page)).status, 400)
    forum.restart = () => {}
    assert.equal((await admin.post(page, { sure: 'yes' })).status, 200)
    // One more was made of how it was just before.
    assert.ok((await forum.backups.list()).filter((b) => b.kind === 'manual').length >= 2)
    const again = await Forum.open(forum.config)
    try {
      assert.equal((await again.sql`SELECT 1 FROM ext_reactions.reactions`).length, 1)
      assert.equal((await again.sql`SELECT 1 FROM posts WHERE body = 'Changed afterwards'`).length, 0)
    } finally {
      await again.close()
    }
    await admin.signIn('ada')
  })

  test('files that are damaged, foreign or too new are refused', async () => {
    const { forum, admin, sql } = t
    const good = await readFile(forum.backups.path(await forum.backups.create(sql, 'manual'))!)
    const tar = Buffer.from(gunzipSync(good))
    const newer = Buffer.from(tar.toString('latin1').replace('0005_marketplace.sql', '9005_marketplace.sql'), 'latin1')
    const sneaky = Buffer.from(tar)
    sneaky.write('files/../../evil\0', tar.indexOf('files/'), 'latin1')
    for (const [name, data] of Object.entries({ cut: good.subarray(0, good.length - 200), foreign: gzipSync(Buffer.from('hello')), text: Buffer.from('hello'), newer: gzipSync(newer), sneaky: gzipSync(sneaky) })) {
      assert.equal((await admin.upload('/admin/system/upload', data, 'x.tar.gz')).status, 303)
      const [b] = (await forum.backups.list()).filter((x) => x.kind === 'uploaded')
      const res = await admin.post(`/admin/system/backups/${b!.file}/restore`, { sure: 'yes' })
      assert.equal(res.status, 400, name)
      assert.ok(!(await readdir(forum.config.dataDir)).includes('restore.json'), name)
      await admin.post(`/admin/system/backups/${b!.file}/remove`)
    }
    assert.equal((await admin.get('/admin/system/backups/..%2f..%2fsecret.key')).status, 404)
  })

  test('only the newest daily backups stay, and a download is the file itself', async () => {
    const { forum, sql, admin } = t
    for (let i = 0; i < 4; i++) await forum.backups.create(sql, 'daily')
    const daily = (await forum.backups.list()).filter((b) => b.kind === 'daily')
    assert.equal(daily.length, 3)
    const res = await admin.get(`/admin/system/backups/${daily[0]!.file}`)
    assert.equal(res.headers.get('content-length'), String(daily[0]!.size))
    assert.match(res.headers.get('content-disposition')!, /attachment/)
  })
})

test('an upgrade makes a backup first, and a failed restore leaves the forum as it was', async () => {
  const place = await testConfig()
  try {
    await (await Forum.open(place.config)).close()
    const sql = connect(place.config.databaseUrl, { max: 1 })
    // As if this database came from a version without the last migration.
    await sql`DELETE FROM _migrations WHERE name LIKE '0005%'`
    await sql`ALTER TABLE extensions DROP COLUMN source, DROP COLUMN latest, DROP COLUMN withdrawn`
    await sql`ALTER TABLE themes DROP COLUMN source, DROP COLUMN latest, DROP COLUMN withdrawn`
    await sql.end()
    const forum = await Forum.open(place.config)
    const [made, ...rest] = await forum.backups.list()
    assert.equal(made?.kind, 'upgrade')
    assert.equal(rest.length, 0)
    await forum.close()

    await writeFile(join(place.config.dataDir, 'restore.json'), JSON.stringify({ file: made!.file }))
    await rm(join(place.config.backupDir, made!.file))
    const after = await Forum.open(place.config)
    const kept = await after.sql`SELECT 1 FROM _migrations`
    await after.close()
    assert.equal(kept.length, (await readdir('migrations')).length)
  } finally {
    await place.close()
  }
})

test('admins hear about a new version once', async () => {
  const t = await testForum()
  let answer: { status: number; body: unknown } = { status: 404, body: {} }
  const github = createServer((_req, res) => {
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body))
  })
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve))
  try {
    const { forum, admin, sql } = t
    forum.updates.address = `http://127.0.0.1:${(github.address() as AddressInfo).port}/`
    assert.equal((await admin.post('/admin/system/check')).status, 303)
    assert.equal(forum.updates.available, null)
    answer = { status: 200, body: { tag_name: 'v99.0.0', html_url: 'https://example.com/r', body: '**Faster** <script>x</script>' } }
    await admin.post('/admin/system/check')
    await admin.post('/admin/system/check')
    const page = (await admin.get('/admin/system')).text
    assert.match(page, /Phurmur 99\.0\.0 is out/)
    assert.match(page, /<strong>Faster<\/strong> &lt;script&gt;/)
    assert.equal((await sql`SELECT 1 FROM notifications WHERE path = '/admin/system'`).length, 1)
    answer = { status: 200, body: { tag_name: `v${version}`, html_url: 'https://example.com/r' } }
    await admin.post('/admin/system/check')
    assert.equal(forum.updates.available, null)
    answer = { status: 200, body: { tag_name: 'nonsense', html_url: 'javascript:alert(1)' } }
    assert.equal((await admin.post('/admin/system/check')).status, 400)
  } finally {
    github.close()
    await t.close()
  }
})

test('the setup guide leads from the first account to a forum with sections', async () => {
  const t = await testForum({ setUp: false })
  try {
    const { forum, sql } = t
    const v = t.visitor()
    const made = await v.post('/setup', { code: SETUP_CODE, name: 'Club', username: 'ada', email: 'ada@example.com', password: PASSWORD })
    assert.equal(made.location, '/admin/guide', made.text)
    assert.match((await v.get('/admin')).text, /Continue the setup guide/)
    assert.equal((await v.post('/admin/guide/look', { accent: '#aa3300', header: 'panel', mode: 'dark' })).location, '/admin/guide/start')
    assert.equal(forum.themes.look.mode, 'dark')
    assert.equal((await v.post('/admin/guide/look', { accent: 'red;}', header: 'panel', mode: 'dark' })).status, 400)
    assert.match((await v.get('/admin/guide/start')).text, /What is the forum for/)
    assert.equal((await v.post('/admin/guide/start', { front: 'latest', sections: 'club' })).location, '/admin/guide/mail')
    const sections = await sql<{ slug: string }[]>`SELECT slug FROM sections ORDER BY position`
    assert.deepEqual(sections.map((s) => s.slug), ['news', 'events', 'talk', 'buy-and-sell'])
    const wilma = await t.member('wilma')
    assert.notEqual((await wilma.post('/s/news/new', { title: 'Mine', body: 'Text' })).status, 303)
    assert.equal((await wilma.post('/s/talk/new', { title: 'Mine', body: 'Text' })).status, 303)
    // Going back doesn't touch sections that are in use.
    assert.doesNotMatch((await v.get('/admin/guide/start')).text, /What is the forum for/)
    await v.post('/admin/guide/start', { front: 'welcome', sections: 'product' })
    assert.equal((await sql`SELECT 1 FROM sections`).length, 4)
    assert.equal((await v.post('/admin/guide/mail', { smtpHost: 'not a host', smtpPort: '587' })).status, 400)
    assert.equal((await v.post('/admin/guide/people', { signUp: 'yes' })).location, '/admin/guide/done')
    await v.get('/admin/guide/done')
    assert.doesNotMatch((await v.get('/admin')).text, /Continue the setup guide/)
    assert.equal((await wilma.get('/admin/guide/look')).status, 404)
  } finally {
    await t.close()
  }
})

describe('your own data', () => {
  let t: TestForum
  before(async () => (t = await testForum()))
  after(() => t.close())
  const read = async (id: string) => {
    const v = t.visitor()
    const first = await v.get(`/t/${id}`)
    return (first.location ? await v.get(first.location) : first).text
  }
  const write = async (who: Awaited<ReturnType<TestForum['member']>>, title: string, body: string) => {
    const res = await who.post('/s/general/new', { title, body })
    assert.equal(res.status, 303, res.text)
    return /\/t\/(\d+)/.exec(res.location!)![1]!
  }

  test('a member downloads everything and nobody else’s', async () => {
    const wilma = await t.member('wilma')
    const finn = await t.member('finn')
    const image = await t.forum.uploads.add(wilma.id, PNG)
    await write(wilma, 'From Wilma', `Hello ![](/uploads/${image})`)
    await write(finn, 'From Finn', 'Private thoughts')
    const [session] = await t.sql<{ token: string }[]>`SELECT encode(token_hash, 'hex') AS token FROM sessions LIMIT 1`
    // The helper reads text, so the stream is taken from the forum itself.
    const { exportMember } = await import('../src/members/data.ts')
    const { findMember } = await import('../src/members/queries.ts')
    const zip = unzipSync(new Uint8Array(await new Response(await exportMember(t.forum, (await findMember(t.sql, { id: wilma.id }))!)).arrayBuffer()))
    const data = strFromU8(zip['data.json']!)
    assert.match(data, /From Wilma/)
    assert.match(data, /wilma@example\.com/)
    assert.doesNotMatch(data, /Private thoughts|finn/)
    assert.ok(!data.includes(session!.token))
    assert.doesNotMatch(data, /scrypt|password_hash/)
    assert.ok(zip[`images/${image}`]!.length > 0)
    const res = await wilma.post('/account/data/download')
    assert.equal(res.headers.get('content-type'), 'application/zip')
    assert.equal((await t.visitor().post('/account/data/download')).status, 302)
  })

  test('deleting an account can keep the posts without a name', async () => {
    const { sql } = t
    const olga = await t.member('olga')
    const id = await write(olga, 'Keep this', 'Useful text')
    await olga.post(`/t/${id}/reply`, { body: 'More' })
    await sql`INSERT INTO jobs (name, data, run_at) VALUES ('mail', ${sql.json({ to: 'olga@example.com', subject: 'x', text: 'x' })}, now() + interval '1 day')`
    assert.equal((await olga.post('/account/data/delete', { password: 'wrong' })).status, 400)
    assert.equal((await olga.post('/account/data/delete', { password: PASSWORD })).status, 200)
    assert.match((await olga.get('/account')).location ?? '', /sign-in/)
    const page = await read(id)
    assert.match(page, /Useful text/)
    assert.doesNotMatch(page, /olga/)
    assert.equal((await t.outbox()).filter((m) => m.to === 'olga@example.com').length, 0)
  })

  test('or remove them, without breaking topics others answered', async () => {
    const { sql } = t
    const per = await t.member('per')
    const kari = await t.member('kari')
    const image = await t.forum.uploads.add(per.id, PNG)
    const alone = await write(per, 'Nobody answered', 'Words of Per')
    const shared = await write(per, 'Somebody answered', `Words of Per ![](/uploads/${image})`)
    await kari.post(`/t/${shared}/reply`, { body: 'Answer' })
    await per.post(`/t/${shared}/reply`, { body: 'Words of Per again' })
    const [post] = await sql<{ id: string }[]>`SELECT id FROM posts WHERE topic_id = ${shared} AND number = 1`
    await sql`INSERT INTO post_edits (post_id, editor_id, body) VALUES (${post!.id}, ${per.id}, 'Older words of Per')`
    assert.equal((await t.admin.post(`/admin/members/${per.id}/remove`, { posts: 'yes' })).status, 400)
    assert.equal((await kari.post(`/admin/members/${per.id}/remove`, { posts: 'yes', sure: 'yes' })).status, 404)
    assert.equal((await t.admin.post(`/admin/members/${per.id}/remove`, { posts: 'yes', sure: 'yes' })).status, 303)
    assert.equal((await t.visitor().get(`/t/${alone}`)).status, 404)
    const page = await read(shared)
    assert.match(page, /Deleted by its author/)
    assert.match(page, /Answer/)
    assert.doesNotMatch(page, /Words of Per/)
    assert.equal((await sql`SELECT 1 FROM post_edits WHERE body LIKE '%Per%'`).length, 0)
    assert.equal(await t.forum.uploads.read(image), null)
    assert.equal((await sql<{ n: number }[]>`SELECT reply_count AS n FROM topics WHERE id = ${shared}`)[0]!.n, 1)
    assert.match((await t.admin.get('/moderation/log')).text, /deleted the account of/)
  })

  test('the only admin and suspended members can’t', async () => {
    const { sql } = t
    assert.match((await t.admin.post('/account/data/delete', { password: PASSWORD })).text, /only admin/)
    const nils = await t.member('nils')
    await sql`UPDATE users SET suspended_until = now() + interval '1 day' WHERE id = ${nils.id}`
    assert.equal((await nils.post('/account/data/delete', { password: PASSWORD })).status, 404)
    assert.equal((await nils.post('/account/data/download')).status, 200)
  })
})

describe('found in the security review', () => {
  let t: TestForum
  before(async () => (t = await testForum()))
  after(() => t.close())

  test('a sign-in link can’t lead to another site', async () => {
    for (const next of ['/.//evil.test', '/x/..//evil.test/a', '//evil.test', '/\\evil.test']) {
      const v = t.visitor()
      assert.equal((await v.post('/sign-in', { name: 'ada', password: PASSWORD, next })).location, '/', next)
    }
  })
  test('addresses from one IPv6 network count as one', async () => {
    const { oneNetwork } = await import('../src/core/limit.ts')
    assert.equal(oneNetwork('2001:db8:0:1::5'), oneNetwork('2001:DB8:0000:1:ffff:1:2:3'))
    assert.notEqual(oneNetwork('2001:db8:0:1::5'), oneNetwork('2001:db8:0:2::5'))
    assert.equal(oneNetwork('::ffff:192.0.2.1'), '192.0.2.1')
    assert.equal(oneNetwork('::1'), '0:0:0:0::/64')
  })
  test('usernames can’t imitate others with look-alike letters', async () => {
    const { validUsername } = await import('../src/members/queries.ts')
    for (const ok of ['ada', 'Bjørn-Åge', 'Андрей', '山田', 'finn_2']) assert.ok(validUsername(ok), ok)
    for (const bad of ['аda', 'ａda', 'α-man', 'a']) assert.ok(!validUsername(bad), bad)
  })
  test('a notification doesn’t name a topic that was hidden since', async () => {
    const bo = await t.member('bo')
    await t.admin.post('/s/general/new', { title: 'Soon secret', body: 'Hi @bo' })
    const notice = async () => (await t.sql<{ id: string }[]>`SELECT id FROM notifications WHERE user_id = ${bo.id}`)[0]?.id
    for (let i = 0; i < 50 && !(await notice()); i++) await new Promise((resolve) => setTimeout(resolve, 20))
    const id = await notice()
    assert.match((await bo.get(`/notifications/${id}`)).location!, /soon-secret/)
    await t.sql`UPDATE topics SET state = 'hidden' WHERE title = 'Soon secret'`
    assert.equal((await bo.get(`/notifications/${id}`)).status, 404)
  })
  test('one inbox gets only a few messages, whoever asks', async () => {
    await t.forum.settings.save(t.sql, { smtpHost: 'localhost', mailFrom: 'f@example.com' })
    for (let i = 0; i < 7; i++) assert.equal((await t.visitor().post('/forgot', { email: 'ada@example.com' })).status, 200)
    assert.equal((await t.outbox()).length, 5)
  })
})
