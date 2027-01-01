const MAX_QUESTION = 150
const MAX_OPTION = 100
const MAX_OPTIONS = 20
const MAX_DAYS = 365

/** @param {import('../../src/extensions/api.ts').ExtensionApi} phurmur */
export default function (phurmur) {
  const { html, sql, t, tn } = phurmur

  phurmur.permission({ id: 'create', label: 'Add polls to their own topics', scope: 'section', defaults: ['members'] })
  phurmur.permission({ id: 'vote', label: 'Vote in polls', scope: 'section', defaults: ['members'] })

  const mayVote = (topic, { member, can }) => !!member && !topic.locked && can('vote', topic.sectionId)
  const mayManage = (post, topic, { member, can }) => !!member
    && (can('moderate', topic.sectionId) || (post.authorId === member.id && !topic.locked && can('create', topic.sectionId)))
  const isOpen = (poll) => !poll.closesAt || poll.closesAt > new Date()

  /** The polls of these posts, with the totals and what this member voted. */
  const load = async (postIds, member) => {
    const polls = await sql`SELECT post_id AS "postId", question, several, closes_at AS "closesAt",
      (SELECT count(DISTINCT v.user_id)::int FROM votes v JOIN options o ON o.id = v.option_id WHERE o.post_id = polls.post_id) AS voters
      FROM polls WHERE post_id = ANY (${postIds}::bigint[])`
    if (!polls.length) return new Map()
    const options = await sql`SELECT o.id, o.post_id AS "postId", o.text, count(v.user_id)::int AS n,
      coalesce(bool_or(v.user_id = ${member?.id ?? null}), false) AS mine
      FROM options o LEFT JOIN votes v ON v.option_id = o.id WHERE o.post_id = ANY (${polls.map((p) => p.postId)}::bigint[])
      GROUP BY o.id ORDER BY o.id`
    return new Map(polls.map((p) => [p.postId, { ...p, options: options.filter((o) => o.postId === p.postId) }]))
  }

  // In the topic

  phurmur.memberData({
    export: (member) => sql`SELECT p.question, o.text AS answer FROM votes v JOIN options o ON o.id = v.option_id JOIN polls p ON p.post_id = o.post_id
      WHERE v.user_id = ${member.id} ORDER BY o.id`,
  })

  phurmur.slot('post.actions', {
    prepare: (posts, { member }) => load(posts.filter((p) => p.number === 1).map((p) => p.id), member),
    render: (post, context, polls) => post.number === 1 && !polls.has(post.id) && mayManage(post, context.topic, context)
      && html`<a href="${phurmur.url(`${post.id}/edit`)}">${t('Add a poll')}</a>`,
  })

  phurmur.slot('post.footer', {
    prepare: (posts, { member }) => load(posts.map((p) => p.id), member),
    render: (post, context, polls) => {
      const poll = polls.get(post.id)
      if (!poll) return null
      const voted = poll.options.some((o) => o.mine)
      const open = isOpen(poll) && !context.topic.locked
      const form = isOpen(poll) && mayVote(context.topic, context) && html`
        <form method="post" action="${phurmur.url(`${post.id}/vote`)}">
          <fieldset>
            <legend class="unseen">${poll.question}</legend>
            ${poll.options.map((o) => html`<label><input type="${poll.several ? 'checkbox' : 'radio'}" name="${poll.several ? `choice-${o.id}` : 'choice'}" value="${o.id}"${o.mine ? html` checked` : ''} /> ${o.text}</label>`)}
          </fieldset>
          <div class="row"><button class="button">${t('Vote')}</button>${poll.several && html`<span class="meta">${t('You can choose more than one.')}</span>`}</div>
        </form>`
      const result = html`<ul class="polls-result">${poll.options.map((o) => {
        const share = poll.voters ? Math.round((o.n / poll.voters) * 100) : 0
        return html`<li><span>${o.text}${o.mine && html` <span class="tag">${t('Your vote')}</span>`}</span><span>${share}% <span class="meta">(${o.n})</span></span>
          <progress max="100" value="${share}" aria-hidden="true"></progress></li>`
      })}</ul>`
      const end = !open ? t('Closed') : poll.closesAt ? html`${t('Open until')} <time datetime="${poll.closesAt.toISOString()}">${phurmur.date(poll.closesAt, true)} UTC</time>` : t('Open')
      const act = (action, label) => html`<form method="post" action="${phurmur.url(`${post.id}/${action}`)}"><button class="link">${label}</button></form>`
      return html`<section class="polls-poll" aria-label="${t('Poll')}">
        <h3>${poll.question}</h3>
        ${!form || voted ? result : form}
        ${form && html`<details><summary>${voted ? t('Change my vote') : t('Show the result')}</summary>${voted ? form : result}</details>`}
        <p class="meta">${tn('{n} person voted.', '{n} people voted.', poll.voters)} ${t('Only the totals are shown.')} ${end}.</p>
        ${mayManage(post, context.topic, context) && html`<div class="tools">
          ${poll.voters === 0 && html`<a href="${phurmur.url(`${post.id}/edit`)}">${t('Change poll')}</a>`}
          ${isOpen(poll) ? act('close', t('Close poll')) : act('open', t('Open again'))}
          <a href="${phurmur.url(`${post.id}/remove`)}">${t('Remove poll')}</a>
        </div>`}
      </section>`
    },
  })

  // Forms

  /** The post, its topic and its poll, if this person may see them. */
  const find = async ({ params, member, can }) => {
    const post = /^[1-9]\d{0,17}$/.test(params.post) ? await phurmur.posts.get(params.post) : null
    const topic = post && (await phurmur.topics.get(post.topicId))
    if (!topic || !can('section.view', topic.sectionId)) return null
    return { post, topic, poll: (await load([post.id], member)).get(post.id) }
  }
  const back = ({ post, topic }) => ({ redirect: phurmur.topics.url(topic, post.number) })
  const say = (found, text) => ({
    title: t('Poll'), status: 400,
    body: html`<p>${text}</p><p><a href="${phurmur.topics.url(found.topic, found.post.number)}">${t('Back to the topic')}</a></p>`,
  })

  phurmur.route('POST', ':post/vote', async (request) => {
    const found = await find(request)
    if (!found?.poll || !mayVote(found.topic, request)) return null
    const { poll } = found
    const { form, member } = request
    const chosen = poll.options.map((o) => o.id).filter((id) => (poll.several ? form[`choice-${id}`] === id : form.choice === id))
    if (!chosen.length) return say(found, t('Choose something first.'))
    const saved = await sql.begin(async (tx) => {
      // Locked, so two votes at once can't both count, and none arrives after the end.
      const [open] = await tx`SELECT 1 FROM polls WHERE post_id = ${poll.postId} AND (closes_at IS NULL OR closes_at > now()) FOR UPDATE`
      if (!open) return false
      await tx`DELETE FROM votes WHERE user_id = ${member.id} AND option_id IN (SELECT id FROM options WHERE post_id = ${poll.postId})`
      await tx`INSERT INTO votes (option_id, user_id) SELECT id, ${member.id} FROM options WHERE post_id = ${poll.postId} AND id = ANY (${chosen}::bigint[])`
      return true
    })
    return saved ? back(found) : say(found, t('This poll is closed.'))
  })

  const editPage = ({ post, topic, poll }, v, problem) => ({
    title: poll ? t('Change poll') : t('Add a poll'),
    status: problem ? 400 : 200,
    body: html`<p class="meta"><a href="${phurmur.topics.url(topic, post.number)}">${t('Back to “{title}”', { title: topic.title })}</a></p>
      <form method="post" class="stack">
        ${problem && html`<p class="problem" role="alert">${problem}</p>`}
        <label for="question">${t('Question')}</label>
        <input id="question" name="question" value="${v.question}" required maxlength="${MAX_QUESTION}" />
        <label for="options">${t('Choices, one per line')}</label>
        <textarea id="options" name="options" rows="6" required>${v.options}</textarea>
        <label for="days">${t('Close after this many days')}</label>
        <input id="days" name="days" type="number" min="1" max="${MAX_DAYS}" value="${v.days}" aria-describedby="days-help" />
        <p id="days-help" class="meta">${t('Leave empty to keep it open until you close it.')}</p>
        <label class="check"><input type="checkbox" name="several" value="yes"${v.several ? html` checked` : ''} /> ${t('People can choose more than one')}</label>
        <p class="meta">${t('You can change the poll until someone has voted.')}</p>
        <button>${poll ? t('Save') : t('Add poll')}</button>
      </form>`,
  })

  const findManaged = async (request) => {
    const found = await find(request)
    return found && (found.post.number === 1 || found.poll) && mayManage(found.post, found.topic, request) ? found : null
  }
  const note = ({ post }, { member }, what) => post.authorId !== member.id && phurmur.posts.moderated({ post, memberId: member.id, what })
  const voted = () => t('Someone has voted, so the poll can’t be changed any more.')

  phurmur.route('GET', ':post/edit', async (request) => {
    const found = await findManaged(request)
    if (!found) return null
    const { poll } = found
    if (poll?.voters) return say(found, voted())
    const days = poll?.closesAt ? Math.max(1, Math.round((poll.closesAt - Date.now()) / 86_400_000)) : ''
    return editPage(found, { question: poll?.question ?? '', options: poll?.options.map((o) => o.text).join('\n') ?? '', days, several: poll?.several })
  })

  phurmur.route('POST', ':post/edit', async (request) => {
    const found = await findManaged(request)
    if (!found) return null
    const { form, member, can } = request
    const { post, topic } = found
    const v = { question: (form.question ?? '').trim().replace(/\s+/g, ' '), options: form.options ?? '', days: (form.days ?? '').trim(), several: form.several === 'yes' }
    const options = v.options.split('\n').map((o) => o.trim().replace(/\s+/g, ' ')).filter(Boolean)
    const again = (problem) => editPage(found, v, problem)
    if (!v.question || v.question.length > MAX_QUESTION) return again(t('Write a question of at most {n} characters.', { n: MAX_QUESTION }))
    if (options.length < 2 || options.length > MAX_OPTIONS) return again(t('Give 2 to {n} choices.', { n: MAX_OPTIONS }))
    if (options.some((o) => o.length > MAX_OPTION)) return again(t('A choice can have at most {n} characters.', { n: MAX_OPTION }))
    if (new Set(options.map((o) => o.toLowerCase())).size < options.length) return again(t('Two of the choices are the same.'))
    if (v.days && !(Number.isInteger(Number(v.days)) && Number(v.days) >= 1 && Number(v.days) <= MAX_DAYS)) return again(t('The number of days must be between 1 and {n}.', { n: MAX_DAYS }))
    if (!can('moderate', topic.sectionId)) {
      const { problem, hold } = await phurmur.posts.check({ sectionId: topic.sectionId, memberId: member.id, text: [v.question, ...options].join('\n') })
      // A poll can't wait for a moderator, so it is refused instead.
      if (problem || hold) return again(problem ?? t('A moderator would have to look at this first. Leave out links and try other words.'))
    }
    const saved = await sql.begin(async (tx) => {
      const closesAt = v.days ? new Date(Date.now() + Number(v.days) * 86_400_000) : null
      await tx`INSERT INTO polls (post_id, question, several, closes_at) VALUES (${post.id}, ${v.question}, ${v.several}, ${closesAt})
        ON CONFLICT (post_id) DO UPDATE SET question = excluded.question, several = excluded.several, closes_at = excluded.closes_at`
      const [vote] = await tx`SELECT 1 FROM votes v JOIN options o ON o.id = v.option_id WHERE o.post_id = ${post.id} LIMIT 1`
      if (vote) throw new Error('voted')
      await tx`DELETE FROM options WHERE post_id = ${post.id}`
      // One at a time, because their ids are their order.
      for (const text of options) await tx`INSERT INTO options (post_id, text) VALUES (${post.id}, ${text})`
      return true
    }).catch((err) => {
      if (err.message === 'voted') return false
      throw err
    })
    if (!saved) return say(found, voted())
    await note(found, request, found.poll ? 'changed the poll' : 'added a poll')
    return back(found)
  })

  for (const [path, closesAt, what] of [['close', () => new Date(), 'closed the poll'], ['open', () => null, 'opened the poll again']]) {
    phurmur.route('POST', `:post/${path}`, async (request) => {
      const found = await findManaged(request)
      if (!found?.poll) return null
      await sql`UPDATE polls SET closes_at = ${closesAt()} WHERE post_id = ${found.post.id}`
      await note(found, request, what)
      return back(found)
    })
  }

  phurmur.route('GET', ':post/remove', async (request) => {
    const found = await findManaged(request)
    return found?.poll ? {
      title: t('Remove poll'),
      body: html`<p>${t('“{question}” and its votes are deleted for good.', { question: found.poll.question })}</p>
        <form method="post" class="row"><button class="button">${t('Remove poll')}</button> <a href="${phurmur.topics.url(found.topic, found.post.number)}">${t('Cancel')}</a></form>`,
    } : null
  })
  phurmur.route('POST', ':post/remove', async (request) => {
    const found = await findManaged(request)
    if (!found?.poll) return null
    await sql`DELETE FROM polls WHERE post_id = ${found.post.id}`
    await note(found, request, `removed the poll “${found.poll.question}”`)
    return back(found)
  })
}
