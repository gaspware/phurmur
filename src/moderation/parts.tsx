import type { Child } from 'hono/jsx'
import { t } from '../core/i18n.ts'
import { MAX_TITLE } from './check.ts'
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

/** A box to pick one of several things. It belongs to the PickBar on the same page, so it can be anywhere. */
export const Pick = ({ id, label, ...rest }: { id: string; label: string; disabled?: boolean }) => (
  <input class="pick" type="checkbox" form="picked" name={`pick-${id}`} aria-label={t('Pick “{title}”', { title: label })} {...rest} />
)
/** What to do with what is picked. public/page.js adds a button that picks everything. */
export const PickBar = ({ action, done, children }: { action: string; done?: string; children: Child }) => (
  <form id="picked" method="post" action={action} class="pick-bar panel">
    <div class="row">
      <strong data-picked={t('{n} picked', { n: '{n}' })}>{t('With what you picked')}</strong>
      <button type="button" class="link" data-pick-all hidden>{t('Pick everything on this page')}</button>
      {done && <a href={done}>{t('Done')}</a>}
    </div>
    {children}
  </form>
)
/** The ids that were picked in a PickBar. */
export const picked = (f: { all: () => Record<string, string> }) =>
  Object.keys(f.all()).flatMap((key) => /^pick-([1-9]\d{0,17})$/.exec(key)?.[1] ?? []).slice(0, 100)

const Buttons = ({ list }: { list: [action: string, label: string][] }) => (
  <div class="row">{list.map(([action, label]) => <button class="button quiet" name="action" value={action}>{label}</button>)}</div>
)
const SectionChoice = ({ id, sections, sectionId }: { id: string; sections: Section[]; sectionId: string }) => (
  <select id={id} name="section">{sections.map((s) => <option value={s.id} selected={s.id === sectionId}>{s.name}</option>)}</select>
)
export const PickTopics = ({ section, sections, page }: { section: Section; sections: Section[]; page: number }) => (
  <PickBar action={`/s/${section.slug}/moderate?page=${page}`} done={`/s/${section.slug}${page > 1 ? `?page=${page}` : ''}`}>
    <Buttons list={[['pin', t('Pin to the top')], ['unpin', t('Unpin')], ['lock', t('Lock')], ['unlock', t('Unlock')], ['hide', t('Hide')], ['show', t('Approve or show again')]]} />
    <div class="row">
      <label for="picked-section">{t('Move to')}</label><SectionChoice id="picked-section" sections={sections} sectionId={section.id} />
      <button class="button quiet" name="action" value="move">{t('Move')}</button>
    </div>
  </PickBar>
)
export const PickPosts = ({ topic, sections, path, page }: { topic: Topic; sections: Section[]; path: string; page: number }) => (
  <PickBar action={`/t/${topic.id}/posts?page=${page}`} done={`${path}${page > 1 ? `?page=${page}` : ''}`}>
    <Buttons list={[['hide', t('Hide')], ['show', t('Approve or show again')]]} />
    <div class="row">
      <label for="picked-into">{t('Move to the topic at')}</label><input id="picked-into" name="into" placeholder="/t/123" />
      <button class="button quiet" name="action" value="move">{t('Move')}</button>
    </div>
    <div class="row">
      <label for="picked-title">{t('Or to a new topic called')}</label><input id="picked-title" name="title" maxlength={MAX_TITLE} />
      <label for="picked-section">{t('in')}</label><SectionChoice id="picked-section" sections={sections} sectionId={topic.sectionId} />
      <button class="button quiet" name="action" value="split">{t('Make the topic')}</button>
    </div>
  </PickBar>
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
    post.author && !own && can('members.warn') && <a href={`/u/${encodeURIComponent(post.author)}/spammer`}>{t('Spammer')}</a>,
  ].filter(Boolean)
}

/** What moderators do with a whole topic. Hiding it is next to the first post. */
export const TopicTools = ({ topic, sections, pick }: { topic: Topic; sections: Section[]; pick: string }) => {
  const Flag = ({ action, label }: { action: string; label: string }) => (
    <form method="post" action={`/t/${topic.id}/moderate`}><button class="link" name="action" value={action}>{label}</button></form>
  )
  return (
    <details class="moderate">
      <summary>{t('Moderate this topic')}</summary>
      <div class="row">
        {topic.pinned ? <Flag action="unpin" label={t('Unpin')} /> : <Flag action="pin" label={t('Pin to the top')} />}
        {topic.locked ? <Flag action="unlock" label={t('Unlock')} /> : <Flag action="lock" label={t('Lock')} />}
        <a href={pick} rel="nofollow">{t('Pick posts to move, hide or split off')}</a>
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
