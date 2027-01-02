// Also the example for people who write extensions. See docs/EXTENSIONS.md.

/** @param {import('../../src/extensions/api.ts').ExtensionApi} phurmur */
export default async function (phurmur) {
  const { html, sql, t } = phurmur

  phurmur.permission({ id: 'mark-any', label: 'Mark answers in other people’s topics', scope: 'section', defaults: ['moderators'] })

  const only = phurmur.setting('sections').split(',').map((s) => s.trim()).filter(Boolean)
  const slugs = new Map((await phurmur.sections.list()).map((s) => [s.id, s.slug]))
  const isOn = (topic) => only.length === 0 || only.includes(slugs.get(topic.sectionId))
  const mayMark = (topic, { member, can }) =>
    isOn(topic) && !!member && (topic.authorId === member.id || can('mark-any', topic.sectionId))

  const answerOf = async (topicId) => {
    const [row] = await sql`SELECT a.post_id AS "postId", p.number FROM answers a JOIN posts p ON p.id = a.post_id AND p.topic_id = a.topic_id AND p.state = 'shown' WHERE a.topic_id = ${topicId}`
    return row
  }

  phurmur.answer(async (topic) => isOn(topic) && (await answerOf(topic.id))?.postId)

  phurmur.slot('topic.header', {
    render: async (topic) => {
      const answer = await answerOf(topic.id)
      return answer && html`<p class="answers-mark">✓ <a href="${phurmur.topics.url(topic, answer.number)}">${t('Go to the answer')}</a></p>`
    },
  })

  phurmur.slot('post.footer', {
    prepare: (posts, { topic }) => answerOf(topic.id),
    render: (post, context, answer) => answer?.postId === post.id && html`<p class="answers-mark">✓ ${t('This is the answer')}</p>`,
  })

  phurmur.slot('post.actions', {
    prepare: (posts, { topic }) => answerOf(topic.id),
    render: (post, context, answer) => {
      if (post.number === 1 || !mayMark(context.topic, context)) return null
      const marked = answer?.postId === post.id
      return html`<form method="post" action="${phurmur.url(`${post.id}/${marked ? 'unmark' : 'mark'}`)}">
        <button class="link">${marked ? t('Not the answer') : t('Mark as answer')}</button>
      </form>`
    },
  })

  phurmur.block({
    slug: 'open',
    name: 'Open questions',
    description: 'Topics without a marked answer',
    schema: {
      fields: [
        { name: 'title', label: 'Title', type: 'text', default: 'Open questions' },
        { name: 'limit', label: 'How many', type: 'number', default: 5, min: 1, max: 30 },
      ],
    },
    render: async ({ title, limit }, { can }) => {
      // Only sections this person may see. A block must check that itself.
      const sections = (await phurmur.sections.list()).filter((s) => can('section.view', s.id) && isOn({ sectionId: s.id })).map((s) => s.id)
      const topics = await sql`SELECT t.id, t.title, t.reply_count AS "replyCount" FROM public.topics t
        WHERE t.state = 'shown' AND t.section_id = ANY (${sections}::bigint[]) AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.topic_id = t.id)
        ORDER BY t.id DESC LIMIT ${limit}`
      return topics.length > 0 && html`<section class="panel">
        ${title && html`<h2>${title}</h2>`}
        <ul class="lines">${topics.map((topic) => html`<li><a href="${phurmur.topics.url(topic)}">${topic.title}</a></li>`)}</ul>
      </section>`
    },
  })

  phurmur.route('POST', ':post/:action', async ({ params, member, can }) => {
    const post = /^[1-9]\d{0,17}$/.test(params.post) ? await phurmur.posts.get(params.post) : null
    const topic = post && (await phurmur.topics.get(post.topicId))
    // The same rules as for showing the button, because anyone can send a form.
    if (!topic || post.number === 1 || !can('section.view', topic.sectionId) || !mayMark(topic, { member, can })) return null
    if (params.action === 'mark') {
      await sql`INSERT INTO answers (topic_id, post_id) VALUES (${topic.id}, ${post.id})
        ON CONFLICT (topic_id) DO UPDATE SET post_id = excluded.post_id, marked_at = now()`
    } else if (params.action === 'unmark') {
      await sql`DELETE FROM answers WHERE topic_id = ${topic.id} AND post_id = ${post.id}`
    } else return null
    return { redirect: phurmur.topics.url(topic, post.number) }
  })
}
