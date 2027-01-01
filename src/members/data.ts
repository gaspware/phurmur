import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import type { Forum } from '../core/forum.ts'
import { inLanguage, t } from '../core/i18n.ts'
import type { Member } from '../extensions/api.ts'
import { topicPath } from '../forum/queries.ts'
import { log, memberActions, recount } from '../moderation/queries.ts'
import { blockEmail } from './spam.ts'

/** Everything the forum knows about a member, for that member. Other people's names stay out, except of those they chose to ignore. */
async function collect(forum: Forum, member: Member) {
  const { sql, config } = forum
  const { id } = member
  const [profile] = await sql`SELECT username, email, email_confirmed_at, created_at, all_read_at, show_online, email_about, auto_follow, summary, language,
    suspended_until, suspended_reason, avatar, password_hash IS NOT NULL AS has_password,
    messages_from, totp_secret IS NOT NULL AS codes_from_app FROM users WHERE id = ${id}`
  const posts = await sql<{ topicId: string; title: string; number: number }[]>`
    SELECT t.id AS "topicId", t.title, s.name AS section, p.number, p.created_at, p.edited_at, p.body,
      CASE WHEN p.number = 1 THEN ARRAY(SELECT g.name FROM topic_tags x JOIN tags g ON g.id = x.tag_id WHERE x.topic_id = t.id ORDER BY x.position) END AS tags,
      CASE WHEN p.number = 1 THEN t.state ELSE p.state END AS state,
      (SELECT coalesce(json_agg(json_build_object('at', e.at, 'title', e.title, 'body', e.body) ORDER BY e.id), '[]')
        FROM post_edits e WHERE e.post_id = p.id) AS earlier_versions
    FROM posts p JOIN topics t ON t.id = p.topic_id JOIN sections s ON s.id = t.section_id WHERE p.author_id = ${id} ORDER BY p.id`
  return {
    forum: config.origin, made_at: new Date(),
    profile,
    earlier_usernames: await sql`SELECT username, changed_at FROM old_usernames WHERE user_id = ${id} ORDER BY changed_at`,
    groups: (await sql<{ name: string }[]>`SELECT g.name FROM user_groups JOIN groups g ON g.id = group_id WHERE user_id = ${id} ORDER BY g.id`).map((g) => g.name),
    outside_accounts: await sql`SELECT issuer, subject, created_at FROM outside_accounts WHERE user_id = ${id}`,
    signed_in: await sql`SELECT created_at, expires_at FROM sessions WHERE user_id = ${id} ORDER BY created_at`,
    posts: posts.map(({ topicId, ...p }) => ({ address: `${config.origin}${topicPath({ id: topicId, title: p.title })}`, ...p })),
    drafts: await sql`SELECT title, tags, body, updated_at FROM drafts WHERE user_id = ${id} ORDER BY id`,
    follows: await sql`SELECT t.id AS topic, t.title, f.created_at FROM follows f JOIN topics t ON t.id = f.topic_id WHERE f.user_id = ${id} AND t.state = 'shown' ORDER BY t.id`,
    follows_more: await sql`SELECT s.name AS section, g.name AS tag, m.username AS member, w.created_at FROM watches w LEFT JOIN sections s ON s.id = w.section_id
      LEFT JOIN tags g ON g.id = w.tag_id LEFT JOIN users m ON m.id = w.member_id WHERE w.user_id = ${id} ORDER BY w.id`,
    saved_posts: await sql`SELECT v.post_id AS post, v.created_at FROM saved_posts v JOIN posts p ON p.id = v.post_id JOIN topics t ON t.id = p.topic_id
      WHERE v.user_id = ${id} AND p.state = 'shown' AND t.state = 'shown' ORDER BY v.created_at`,
    ignored_members: await sql`SELECT u.username, i.created_at FROM ignores i JOIN users u ON u.id = i.ignored_id WHERE i.user_id = ${id} ORDER BY i.created_at`,
    private_messages: await sql`SELECT m.conversation_id AS conversation, c.title, m.created_at, m.body FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.author_id = ${id} ORDER BY m.id`,
    conversations: await sql`SELECT conversation_id AS conversation, read_number AS read FROM conversation_members WHERE user_id = ${id} ORDER BY conversation_id`,
    message_reports: await sql`SELECT message_id AS message, reason, created_at, handled_at FROM message_reports WHERE reporter_id = ${id} ORDER BY id`,
    passkeys: await sql`SELECT name, created_at, used_at FROM passkeys WHERE user_id = ${id} ORDER BY created_at`,
    api_keys: await sql`SELECT name, can_write, created_at, used_at FROM api_keys WHERE user_id = ${id} ORDER BY id`,
    push_devices: await sql`SELECT endpoint, created_at FROM push_devices WHERE user_id = ${id} ORDER BY id`,
    read_topics: await sql`SELECT topic_id AS topic, read_at FROM topic_reads WHERE user_id = ${id} ORDER BY topic_id`,
    notifications: await sql`SELECT kind, topic_id AS topic, text, created_at, seen_at FROM notifications WHERE user_id = ${id} ORDER BY id`,
    warnings: await sql`SELECT reason, created_at, seen_at FROM warnings WHERE user_id = ${id} ORDER BY id`,
    reports: await sql`SELECT post_id AS post, reason, created_at, handled_at FROM reports WHERE reporter_id = ${id} ORDER BY id`,
    images: await sql`SELECT file, name, size, created_at FROM uploads WHERE user_id = ${id} ORDER BY created_at`,
    extensions: await forum.ext.exportMember(member),
  }
}

/** A zip with data.json and the member's images and files. One at a time is in memory. */
export async function exportMember(forum: Forum, member: Member): Promise<ReadableStream<Uint8Array>> {
  const data = await collect(forum, member)
  const images = data.images.map((x) => ({ file: String(x.file), as: x.name ? `files/${String(x.file).slice(0, 8)}-${x.name}` : `images/${x.file}` }))
  const ready: Uint8Array[] = []
  let failed: Error | null = null
  const zip = new Zip((err, chunk) => (err ? (failed = err) : ready.push(chunk)))
  let started = false
  return new ReadableStream({
    async pull(controller) {
      // Until there is something to send. An image can be gone, and adds nothing.
      while (!ready.length && !failed) {
        if (!started) {
          started = true
          const file = new ZipDeflate('data.json')
          zip.add(file)
          file.push(new TextEncoder().encode(JSON.stringify(data, null, 2)), true)
          if (!images.length) zip.end()
          continue
        }
        const next = images.shift()
        if (!next) return controller.close()
        const bytes = await forum.uploads.read(next.file)
        if (bytes) {
          const file = new ZipPassThrough(next.as)
          zip.add(file)
          file.push(bytes, true)
        }
        if (!images.length) zip.end()
      }
      if (failed) return controller.error(failed)
      for (const chunk of ready.splice(0)) controller.enqueue(chunk)
    },
  })
}

/**
 * Deletes an account. What the member wrote stays without a name, or goes too when posts is true. A topic others
 * answered stays, with its first post emptied, unless it is spam. Then the address can't sign up again either. False when this is the only admin.
 */
export async function deleteMember(forum: Forum, member: Member, { posts, actorId, spam = false }: { posts: boolean; actorId?: string; spam?: boolean }): Promise<boolean> {
  const { id } = member
  // What stays is for everyone, so it is in the language of the forum.
  const done = await inLanguage(null, () => forum.sql.begin(async (tx) => {
    // Locked, so two admins can't leave at the same moment.
    const [admins] = await tx<{ id: string }[]>`SELECT id FROM groups WHERE system = 'admins' FOR UPDATE`
    const inAdmins = await tx<{ id: string }[]>`SELECT user_id AS id FROM user_groups WHERE group_id = ${admins!.id}`
    if (inAdmins.length === 1 && inAdmins[0]!.id === id) return false
    const [user] = await tx<{ email: string }[]>`SELECT email FROM users WHERE id = ${id} FOR UPDATE`
    if (!user) return true
    if (posts) {
      const alone = await tx<{ id: string }[]>`SELECT id FROM topics t WHERE author_id = ${id}
        AND (${spam} OR NOT EXISTS (SELECT 1 FROM posts WHERE topic_id = t.id AND author_id IS DISTINCT FROM ${id}))`
      const ids = alone.map((x) => x.id)
      await tx`UPDATE moderation_log SET subject = ${t('a deleted topic')}, detail = '' WHERE topic_id = ANY (${ids}::bigint[])`
      await tx`DELETE FROM topics WHERE id = ANY (${ids}::bigint[])`
      const gone = await tx<{ topicId: string }[]>`DELETE FROM posts WHERE author_id = ${id} AND number > 1 RETURNING topic_id AS "topicId"`
      await recount(tx, [...new Set(gone.map((x) => x.topicId))])
      await tx`DELETE FROM messages WHERE author_id = ${id}`
      await tx`UPDATE posts SET body = ${`*${t('Deleted by its author.')}*`}, edited_at = now() WHERE author_id = ${id}`
    }
    await tx`DELETE FROM post_edits e USING posts p WHERE p.id = e.post_id AND p.author_id = ${id}`
    await tx`DELETE FROM post_uploads u USING posts p WHERE p.id = u.post_id AND p.author_id = ${id} AND strpos(p.body, u.file) = 0`
    await tx`DELETE FROM jobs WHERE name = 'mail' AND lower(data->>'to') = lower(${user.email})`
    await tx`UPDATE moderation_log SET subject = ${t('a deleted member')}, detail = '' WHERE user_id = ${id} AND action = ANY (${memberActions})`
    if (spam) await blockEmail(tx, user.email)
    await tx`DELETE FROM users WHERE id = ${id}`
    if (actorId) await log(tx, { actorId, action: 'remove', subject: t('a member'), detail: posts ? t('with everything they wrote') : '' })
    return true
  }))
  if (done) {
    await forum.ext.removeMember(member)
    await forum.uploads.cleanUp()
  }
  return done
}
