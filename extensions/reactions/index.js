/** @param {import('../../src/extensions/api.ts').ExtensionApi} phurmur */
export default function (phurmur) {
  const { html, sql, t } = phurmur

  /** Name by emoji, in the admin's order. */
  const choices = new Map(phurmur.setting('choices').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const [emoji, ...name] = line.split(/\s+/)
    return [emoji, name.join(' ') || emoji]
  }))
  // The names the admin didn't change are translated.
  const nameOf = (emoji) => t(choices.get(emoji))

  phurmur.permission({ id: 'react', label: 'React to posts', scope: 'section', defaults: ['members'] })

  const mayReact = (post, topic, { member, can }) => !!member && post.authorId !== member.id && can('react', topic.sectionId)

  phurmur.slot('post.footer', {
    prepare: async (posts, { member }) => {
      const ids = posts.map((p) => p.id)
      const rows = await sql`SELECT post_id AS "postId", emoji, count(*)::int AS n, coalesce(bool_or(user_id = ${member?.id ?? null}), false) AS mine
        FROM reactions WHERE post_id = ANY (${ids}::bigint[]) GROUP BY post_id, emoji`
      return Map.groupBy(rows, (r) => r.postId)
    },
    render: (post, context, byPost) => {
      const given = new Map((byPost.get(post.id) ?? []).map((r) => [r.emoji, r]))
      const may = mayReact(post, context.topic, context)
      const all = [...choices.keys()].map((emoji) => ({ emoji, name: nameOf(emoji), n: given.get(emoji)?.n ?? 0, mine: given.get(emoji)?.mine ?? false }))
      const used = all.filter((r) => r.n > 0)
      const unused = all.filter((r) => r.n === 0)
      if (!used.length && !may) return null
      const button = ({ emoji, name, n, mine }) => html`<button name="emoji" value="${emoji}" title="${name}" aria-pressed="${mine ? 'true' : 'false'}"><span aria-hidden="true">${emoji}</span><span class="unseen">${name}</span>${n > 0 && html` ${n}`}</button>`
      const list = may
        ? used.map(button)
        : used.map(({ emoji, name, n }) => html`<span class="reactions-count" title="${name}"><span aria-hidden="true">${emoji}</span><span class="unseen">${name}</span> ${n}</span>`)
      const who = used.length > 0 && html`<a href="${phurmur.url(post.id)}" rel="nofollow">${t('Who?')}</a>`
      if (!may) return html`<div class="reactions">${list}${who}</div>`
      return html`<form class="reactions" method="post" action="${phurmur.url(post.id)}">
        ${list}
        ${unused.length > 0 && html`<details><summary title="${t('React')}">☺${used.length ? html`<span class="unseen">${t('React')}</span>` : ` ${t('React')}`}</summary><div>${unused.map(button)}</div></details>`}
        ${who}
      </form>`
    },
  })

  phurmur.memberData({
    export: (member) => sql`SELECT post_id AS post, emoji, created_at FROM reactions WHERE user_id = ${member.id} ORDER BY created_at`,
  })

  phurmur.slot('profile', {
    render: async (member) => {
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM reactions r
        JOIN public.posts p ON p.id = r.post_id AND p.state = 'shown' JOIN public.topics t ON t.id = p.topic_id AND t.state = 'shown'
        WHERE p.author_id = ${member.id} AND r.emoji = ANY (${[...choices.keys()]})`
      return n > 0 && html`<p class="meta">${t('Reactions received: {n}', { n })}</p>`
    },
  })

  /** The post and its topic, if this person may see them. */
  const find = async ({ params, can }) => {
    const post = /^[1-9]\d{0,17}$/.test(params.post) ? await phurmur.posts.get(params.post) : null
    const topic = post && (await phurmur.topics.get(post.topicId))
    return topic && can('section.view', topic.sectionId) ? { post, topic } : null
  }

  phurmur.route('GET', ':post', async (request) => {
    const found = await find(request)
    if (!found) return null
    const { post, topic } = found
    const people = await sql`SELECT r.emoji, u.username FROM reactions r JOIN public.users u ON u.id = r.user_id
      WHERE r.post_id = ${post.id} ORDER BY r.created_at DESC LIMIT 500`
    return {
      title: t('Reactions'),
      body: html`<p><a href="${phurmur.topics.url(topic, post.number)}">${t('Back to the post')}</a></p>
        ${[...choices.keys()].map((emoji) => [emoji, nameOf(emoji), people.filter((p) => p.emoji === emoji)]).filter(([, , list]) => list.length).map(([emoji, name, list]) => html`
          <h2><span aria-hidden="true">${emoji}</span> ${name}</h2>
          <p class="people">${list.map((p) => html`<a href="/u/${encodeURIComponent(p.username)}">${p.username}</a> `)}</p>`)}`,
    }
  })

  phurmur.route('POST', ':post', async (request) => {
    const found = await find(request)
    const { emoji } = request.form
    if (!found || !choices.has(emoji) || !mayReact(found.post, found.topic, request)) return null
    const { post, topic } = found
    const { member } = request
    // Pressing the same one again takes it back.
    const taken = await sql`DELETE FROM reactions WHERE post_id = ${post.id} AND user_id = ${member.id} AND emoji = ${emoji}`
    if (!taken.count) {
      await sql`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${post.id}, ${member.id}, ${emoji})
        ON CONFLICT (post_id, user_id) DO UPDATE SET emoji = excluded.emoji, created_at = now()`
      if (phurmur.setting('notify') && post.authorId) {
        const first = await sql`INSERT INTO told (post_id) VALUES (${post.id}) ON CONFLICT DO NOTHING`
        if (first.count) await phurmur.notify(post.authorId, () => ({ text: t('{name} reacted to your post: {reaction}', { name: member.username, reaction: `${emoji} ${nameOf(emoji)}` }), path: `/posts/${post.id}` }))
      }
    }
    return { redirect: phurmur.topics.url(topic, post.number) }
  })
}
