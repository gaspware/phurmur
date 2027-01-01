import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'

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
  return {
    hold: isNew && shown < s.approveFirst ? t('One of this member’s first posts')
      : word ? t('Contains “{word}”', { word })
      : newcomer && links > s.newcomerLinks ? t('Many links from a new member')
      : undefined,
  }
}
