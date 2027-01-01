import type { Forum } from '../core/forum.ts'
import { inLanguage, t } from '../core/i18n.ts'

export const MAX_BODY = 20_000
export const MAX_TITLE = 150
/** From this many posts on, someone is no longer a newcomer. */
export const NEWCOMER_POSTS = 5

const plain = (text: string) => text.normalize('NFKC').toLowerCase()

/** Spam limits. Says why a post can't be saved, or why it must wait for a moderator. */
export async function checkPost(
  forum: Forum, post: { memberId: string; sectionId: string; title: string | null; body: string; postId: string | null },
): Promise<{ problem?: string; hold?: string }> {
  const s = forum.settings.all
  const [count] = await forum.sql<{ shown: number; hour: number }[]>`
    SELECT count(*) FILTER (WHERE p.state = 'shown' AND t.state = 'shown')::int AS shown,
      count(*) FILTER (WHERE p.created_at > now() - interval '1 hour')::int AS hour
    FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.author_id = ${post.memberId}`
  const { shown, hour } = count!
  const newcomer = shown < NEWCOMER_POSTS
  const isNew = post.postId === null
  if (isNew && newcomer && hour >= s.newcomerPerHour) {
    return { problem: t('New members can write {n} posts an hour. Try again later.', { n: s.newcomerPerHour }) }
  }
  const text = plain(`${post.title ?? ''}\n${post.body}`)
  const word = s.heldWords.find((w) => text.includes(plain(w)))
  const links = text.match(/https?:\/\/|www\.|\]\(\/uploads\//g)?.length ?? 0
  // Moderators read this, so it isn't in the language of the member.
  return inLanguage(null, () => ({
    hold: isNew && shown < s.approveFirst ? t('One of this member’s first posts')
      : word ? t('Contains “{word}”', { word })
      : newcomer && links > s.newcomerLinks ? t('Many links from a new member')
      : undefined,
  }))
}

/** Why a post can't be saved, or why it has to wait for a moderator. The same for a post written on the page and by email. */
export async function checkWritten(
  forum: Forum, limit: { take: (key: string) => boolean }, { id, can }: { id: string; can: (permission: string, sectionId: string) => boolean },
  post: { sectionId: string; title: string | null; body: string; postId: string | null },
): Promise<{ problem?: string; hold?: string }> {
  if (post.title !== null && (!post.title || post.title.length > MAX_TITLE)) return { problem: t('Give the topic a title of at most 150 characters.') }
  if (!post.body || post.body.length > MAX_BODY) return { problem: t('Write a message of at most 20,000 characters.') }
  if (!limit.take(id)) return { problem: t('You are posting very quickly. Wait a minute and try again.') }
  const input = { memberId: id, ...post }
  // Moderators don't have to approve each other.
  const moderator = can('moderate', post.sectionId)
  const own = moderator ? {} : await checkPost(forum, input)
  if (own.problem) return own
  const theirs = await forum.ext.checkPost(input)
  return { problem: theirs.problem, hold: moderator ? undefined : (own.hold ?? theirs.hold) }
}
