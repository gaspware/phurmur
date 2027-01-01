import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { testForum, type TestForum } from './helpers.ts'

// The extensions that come with Phurmur. Marked answers is in extensions.test.ts.

let f: TestForum
type Member = Awaited<ReturnType<TestForum['member']>>
before(async () => {
  f = await testForum()
  for (const id of ['reactions', 'polls']) await f.admin.post(`/admin/extensions/${id}/on`)
  assert.deepEqual(f.errors, [])
})
after(() => f.close())

/** A new topic, with the id of its first post. */
const write = async (member: Member, title: string) => {
  const url = (await member.post('/s/general/new', { title, body: 'Text' })).location!
  const [post] = await f.sql<{ id: string; topic: string }[]>`SELECT id, topic_id AS topic FROM posts ORDER BY id DESC LIMIT 1`
  return { url, ...post! }
}

test('reactions: give, change, take back', async () => {
  const [bo, cy, di] = [await f.member('bo'), await f.member('cy'), await f.member('di')]
  const { url, id } = await write(bo, 'Nice?')
  const react = (who: { post: Member['post'] }, emoji: string) => who.post(`/x/reactions/${id}`, { emoji })
  assert.equal((await react(cy, '👍')).location, `${url}#post-1`)
  await react(di, '👍')
  await react(di, '🎉')
  // Not your own post, not as a visitor, and nothing the admin didn't choose.
  for (const [who, emoji] of [[bo, '👍'], [f.visitor(), '👍'], [cy, '💩'], [cy, '']] as const) assert.equal((await react(who, emoji)).status, 404)

  const seen = (await cy.get(url)).text
  assert.match(seen, /value="👍" title="Like" aria-pressed="true"/)
  assert.match(seen, /value="🎉" title="Celebrate" aria-pressed="false"/)
  const visitor = (await f.visitor().get(url)).text
  assert.match(visitor, /reactions-count/)
  assert.doesNotMatch(visitor, /name="emoji"/)
  assert.doesNotMatch((await bo.get(url)).text, /name="emoji"/)
  const list = (await bo.get(`/x/reactions/${id}`)).text
  assert.match(list, /Like<\/h2>[\s\S]*>cy<[\s\S]*Celebrate<\/h2>[\s\S]*>di</)
  assert.match((await bo.get('/u/bo')).text, /Reactions received: 2/)

  await react(cy, '👍')
  assert.equal((await f.sql`SELECT 1 FROM ext_reactions.reactions`).length, 1)
  // Giving it again is no news.
  await react(cy, '👍')
  const notices = (await bo.get('/notifications')).text
  assert.match(notices, /cy reacted to your post: 👍 Like/)
  assert.equal(notices.match(/reacted to your post/g)!.length, 1)

  await f.admin.post('/admin/extensions/reactions/settings', { choices: '🚀 Launch\n\n🎉', notify: 'yes' })
  const after = (await cy.get(url)).text
  assert.doesNotMatch(after, /👍/)
  assert.match(after, /title="Launch"/)
  assert.deepEqual(f.errors, [])
})

test('reactions stay out of hidden posts and sections', async () => {
  const [eve, fay] = [await f.member('eve'), await f.member('fay')]
  const { id, topic } = await write(eve, 'Hidden later')
  await f.sql`UPDATE topics SET state = 'hidden' WHERE id = ${topic}`
  assert.equal((await fay.post(`/x/reactions/${id}`, { emoji: '🎉' })).status, 404)
  assert.equal((await fay.get(`/x/reactions/${id}`)).status, 404)
})

const poll = { question: 'Which  one?', options: 'Red\nGreen <b>\n\nBlue', days: '', several: '' }
const optionIds = async (postId: string) => (await f.sql<{ id: string }[]>`SELECT id FROM ext_polls.options WHERE post_id = ${postId} ORDER BY id`).map((o) => o.id)

test('polls: add, vote, change the vote, close', async () => {
  const [gus, hal, ivy] = [await f.member('gus'), await f.member('hal'), await f.member('ivy')]
  const { url, id } = await write(gus, 'Colours')
  assert.match((await gus.get(url)).text, /Add a poll/)
  assert.doesNotMatch((await hal.get(url)).text, /Add a poll/)
  assert.equal((await hal.post(`/x/polls/${id}/edit`, poll)).status, 404)
  for (const [wrong, why] of [[{ question: '' }, /Write a question/], [{ options: 'One' }, /2 to 20/], [{ options: 'a\nA' }, /are the same/], [{ days: '0.5' }, /between 1 and/]] as const) {
    const answer = await gus.post(`/x/polls/${id}/edit`, { ...poll, ...wrong })
    assert.equal(answer.status, 400)
    assert.match(answer.text, why)
  }
  assert.equal((await gus.post(`/x/polls/${id}/edit`, poll)).location, `${url}#post-1`)
  await gus.post(`/x/polls/${id}/edit`, { ...poll, days: '7' })
  const ids = await optionIds(id)
  assert.equal(ids.length, 3)

  const before = (await hal.get(url)).text
  assert.match(before, /type="radio" name="choice"[\s\S]*Green &lt;b&gt;[\s\S]*Open until/)
  assert.doesNotMatch((await f.visitor().get(url)).text, /type="radio"/)
  assert.equal((await f.visitor().post(`/x/polls/${id}/vote`, { choice: ids[0]! })).status, 404)
  assert.match((await hal.post(`/x/polls/${id}/vote`)).text, /Choose something/)
  assert.equal((await hal.post(`/x/polls/${id}/vote`, { choice: '999999' })).status, 400)
  await hal.post(`/x/polls/${id}/vote`, { choice: ids[0]! })
  await ivy.post(`/x/polls/${id}/vote`, { choice: ids[0]! })
  await hal.post(`/x/polls/${id}/vote`, { choice: ids[2]! })
  const result = (await hal.get(url)).text
  assert.match(result, /Red[\s\S]*50%[\s\S]*Blue[\s\S]*Your vote[\s\S]*50%[\s\S]*2 people voted/)
  assert.match((await gus.post(`/x/polls/${id}/edit`, poll)).text, /Someone has voted/)

  await gus.post(`/x/polls/${id}/close`)
  assert.match((await ivy.post(`/x/polls/${id}/vote`, { choice: ids[1]! })).text, /closed/)
  assert.doesNotMatch((await ivy.get(url)).text, /type="radio"/)
  assert.equal((await hal.post(`/x/polls/${id}/open`)).status, 404)
  assert.deepEqual(f.errors, [])
})

test('polls: several choices, moderators and merged topics', async () => {
  const [jo, kim, mod] = [await f.member('jo'), await f.member('kim'), await f.member('mona', 'Moderators')]
  const one = await write(jo, 'First')
  const two = await write(jo, 'Second')
  await jo.post(`/x/polls/${two.id}/edit`, { ...poll, several: 'yes' })
  const ids = await optionIds(two.id)
  await kim.post(`/x/polls/${two.id}/vote`, { [`choice-${ids[0]}`]: ids[0]!, [`choice-${ids[1]}`]: ids[1]! })
  assert.match((await jo.get(two.url)).text, /100%[\s\S]*100%[\s\S]*0%[\s\S]*1 person voted/)

  await f.sql`UPDATE topics SET locked = true WHERE id = ${two.topic}`
  assert.equal((await kim.post(`/x/polls/${two.id}/vote`, { [`choice-${ids[2]}`]: ids[2]! })).status, 404)
  assert.equal((await jo.post(`/x/polls/${two.id}/remove`)).status, 404)
  await f.sql`UPDATE topics SET locked = false WHERE id = ${two.topic}`

  // The votes follow the post into the other topic.
  await mod.post(`/t/${two.topic}/moderate`, { action: 'merge', into: one.topic })
  assert.match((await jo.get(one.url)).text, /1 person voted/)

  assert.match((await mod.get(`/x/polls/${two.id}/remove`)).text, /deleted for good/)
  await mod.post(`/x/polls/${two.id}/remove`)
  assert.doesNotMatch((await jo.get(one.url)).text, /polls-poll/)
  assert.match((await mod.get('/moderation/log')).text, /changed something in[\s\S]*Polls: removed the poll “Which one\?”/)
})

test('a poll can’t be used to get around the spam limits', async () => {
  const leo = await f.member('leo')
  const { id } = await write(leo, 'Look')
  await f.forum.settings.save(f.sql, { heldWords: ['casino'] })
  const refused = await leo.post(`/x/polls/${id}/edit`, { ...poll, question: 'Best Casino?' })
  assert.equal(refused.status, 400)
  assert.match(refused.text, /moderator would have to look/)
  assert.match((await leo.post(`/x/polls/${id}/edit`, { ...poll, options: 'https://a.test\nhttps://b.test' })).text, /moderator would have to look/)
  await f.forum.settings.save(f.sql, { heldWords: [] })
})
