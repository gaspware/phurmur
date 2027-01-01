import { t } from '../core/i18n.ts'
import type { Post, Section, State, Topic } from '../forum/queries.ts'
import type { Who } from '../web/context.tsx'

export const StateTag = ({ state }: { state: State }) =>
  state === 'shown' ? null : <span class="tag">{state === 'waiting' ? t('Waiting for approval') : t('Hidden')}</span>

/** One button that does something to a post, or to the topic when it is the first one. */
export const Act = ({ id, action, label, back }: { id: string; action: string; label: string; back?: string }) => (
  <form method="post" action={`/posts/${id}/moderate`}>
    <input type="hidden" name="action" value={action} />
    {back && <input type="hidden" name="back" value={back} />}
    <button class="link">{label}</button>
  </form>
)

/** What the person looking at a post may do about it, for the menu of the post. */
export function postTools({ post, topic, who, moderator }: { post: Post; topic: Topic; who: Who; moderator: boolean }) {
  const { user, can, isAdmin } = who
  const own = post.authorId === user?.id
  const state = post.number === 1 ? topic.state : post.state
  return [
    user && !own && !moderator && !user.suspended && <a href={`/posts/${post.id}/report`}>{t('Report')}</a>,
    moderator && state !== 'shown' && <Act id={post.id} action="show" label={state === 'waiting' ? t('Approve') : t('Show again')} />,
    moderator && state !== 'hidden' && <Act id={post.id} action="hide" label={post.number === 1 ? t('Hide topic') : t('Hide')} />,
    moderator && post.editedAt && <a href={`/posts/${post.id}/history`}>{t('Earlier versions')}</a>,
    isAdmin && state === 'hidden' && <a href={`/posts/${post.id}/delete`}>{t('Delete for good')}</a>,
    post.author && !own && can('members.warn') && <a href={`/u/${encodeURIComponent(post.author)}/moderate`}>{t('Warn')}</a>,
  ].filter(Boolean)
}

/** What moderators do with a whole topic. Hiding it is next to the first post. */
export const TopicTools = ({ topic, sections }: { topic: Topic; sections: Section[] }) => {
  const Flag = ({ action, label }: { action: string; label: string }) => (
    <form method="post" action={`/t/${topic.id}/moderate`}><button class="link" name="action" value={action}>{label}</button></form>
  )
  return (
    <details class="moderate">
      <summary>{t('Moderate this topic')}</summary>
      <div class="row">
        {topic.pinned ? <Flag action="unpin" label={t('Unpin')} /> : <Flag action="pin" label={t('Pin to the top')} />}
        {topic.locked ? <Flag action="unlock" label={t('Unlock')} /> : <Flag action="lock" label={t('Lock')} />}
      </div>
      <form method="post" action={`/t/${topic.id}/moderate`} class="row">
        <label for="move-to">{t('Move to')}</label>
        <select id="move-to" name="section">{sections.map((s) => <option value={s.id} selected={s.id === topic.sectionId}>{s.name}</option>)}</select>
        <button class="button quiet" name="action" value="move">{t('Move')}</button>
      </form>
      <form method="post" action={`/t/${topic.id}/moderate`} class="row">
        <label for="merge-into">{t('Merge into the topic at')}</label>
        <input id="merge-into" name="into" required placeholder="/t/123" />
        <button class="button quiet" name="action" value="merge">{t('Merge')}</button>
      </form>
    </details>
  )
}
