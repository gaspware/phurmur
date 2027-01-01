import { t, tn } from '../core/i18n.ts'
import type { Db } from '../db/client.ts'
import { Pick, StateTag } from '../moderation/parts.tsx'
import type { Forum } from '../core/forum.ts'
import { slotContext, type C, type Web } from '../web/context.tsx'
import { Icon } from '../web/icons.tsx'
import { Author, Avatar, Time } from '../web/parts.tsx'
import * as q from './queries.ts'
import { tagPath, tagsOf } from './tags.ts'
import { unreadOf, unreadSections } from './reading.ts'

export const sectionColours = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const
/** One emoji, or up to two letters. */
export const isIcon = (text: string) => text.length <= 30 && [...new Intl.Segmenter().segment(text)].length <= (/^[\p{L}\p{N}]+$/u.test(text) ? 2 : 1)

export const New = ({ href }: { href?: string }) => (href ? <a class="tag new" href={href}>{t('New')}</a> : <span class="tag new">{t('New')}</span>)

export const SectionIcon = ({ section: { icon, colour } }: { section: q.Section }) => (
  <span class={`section-icon ${colour && `colour-${colour}`}`} aria-hidden="true">{icon || <Icon name="talk" />}</span>
)
export const Crumbs = ({ sections, home = '/', label }: { sections: q.Section[]; home?: string; label?: string }) => (
  <nav class="crumbs" aria-label={t('Where you are')}><a href={home}>{label ?? t('All sections')}</a>{sections.map((s) => <> <span aria-hidden="true">›</span> <a href={`/s/${s.slug}`}>{s.name}</a></>)}</nav>
)

export const Tags = ({ tags }: { tags?: { name: string; slug?: string }[] }) => (!tags?.length ? null : (
  <ul class="topic-tags" aria-label={t('Tags')}>
    {tags.map(({ name, slug }) => <li>{slug ? <a href={tagPath({ slug })} rel="tag">{name}</a> : <span>{name}</span>}</li>)}
  </ul>
))

export type SectionStyle = 'list' | 'cards' | 'compact' | 'grouped'
export type TopicStyle = 'list' | 'cards' | 'compact'
/** How lists look on this forum. The preview of the look editor shows its own choice. */
export const listStyles = (web: Pick<Web, 'forum'>, c: C) => {
  const { sections, topics } = c.get('draft')?.look ?? web.forum.themes.look
  return { sections, topics }
}

/**
 * Sections with what is below them, in one of four ways. Counts and the latest topic cover the
 * sections below too, or a busy section would look empty.
 */
export async function sectionList(db: Db, c: C, { sections, all, style }: { sections: q.SectionSummary[]; all: q.SectionSummary[]; style: SectionStyle }) {
  const [latest, unread] = await Promise.all([q.latestTopics(db, all.map((s) => s.id), c.var.who.user?.id), unreadSections(db, c.var.who.user?.id)])
  const info = (s: q.SectionSummary) => {
    const below = all.filter((x) => x.parentId === s.id)
    const both = [s, ...below]
    const sum = (key: 'topics' | 'posts') => both.reduce((n, x) => n + x[key], 0)
    return {
      s, below, topics: sum('topics'), posts: sum('posts'), isNew: both.some((x) => unread.has(x.id)),
      last: latest.filter((x) => both.some((b) => b.id === x.sectionId)).sort((a, b) => +b.lastPostAt - +a.lastPostAt)[0],
    }
  }
  const Below = ({ below }: { below: q.SectionSummary[] }) => (below.length ? (
    <p class="below"><span class="unseen">{t('Sections inside')}</span>{below.map((x) => <a href={`/s/${x.slug}`} class={unread.has(x.id) ? 'fresh' : undefined}>{x.name}</a>)}</p>
  ) : null)
  const Counts = ({ topics, posts }: { topics: number; posts: number }) => (
    <p class="meta counts"><span>{tn('{n} topic', '{n} topics', topics)}</span> <span>{tn('{n} post', '{n} posts', posts)}</span></p>
  )
  const Last = ({ last }: { last?: q.LatestTopic }) => (last ? (
    <div class="last">
      <Avatar name={last.lastAuthor} src={last.lastAvatar} />
      <p><a href={q.topicPath(last)}>{last.title}</a> <span class="meta"><Author name={last.lastAuthor} /> · <Time at={last.lastPostAt} /></span></p>
    </div>
  ) : <p class="last meta">{t('No topics yet.')}</p>)
  const Heading = style === 'grouped' ? 'h3' : 'h2'
  const Name = ({ s, isNew }: { s: q.SectionSummary; isNew: boolean }) => <Heading><a href={`/s/${s.slug}`}>{s.name}</a> {isNew && <New />}</Heading>

  const row = (section: q.SectionSummary) => {
    const { s, below, topics, posts, isNew, last } = info(section)
    return (
      <li>
        <SectionIcon section={s} />
        <div class="what"><Name s={s} isNew={isNew} />{s.description && <p>{s.description}</p>}<Below below={below} /></div>
        <Counts topics={topics} posts={posts} />
        <Last last={last} />
      </li>
    )
  }
  if (style === 'cards') {
    return (
      <ul class="section-cards">
        {sections.map(info).map(({ s, below, topics, posts, isNew, last }) => (
          <li class={`panel ${s.colour && `colour-${s.colour}`}`}>
            <div class="card-head"><SectionIcon section={s} /><Name s={s} isNew={isNew} /></div>
            {s.description && <p>{s.description}</p>}
            <Below below={below} />
            <Counts topics={topics} posts={posts} />
            <Last last={last} />
          </li>
        ))}
      </ul>
    )
  }
  if (style === 'compact') {
    return (
      <ul class="list compact">
        {sections.map(info).map(({ s, below, topics, isNew, last }) => (
          <li>
            <SectionIcon section={s} />
            <div class="what"><Name s={s} isNew={isNew} /><Below below={below} /></div>
            <p class="meta">{tn('{n} topic', '{n} topics', topics)}{last && <> · <Time at={last.lastPostAt} /></>}</p>
          </li>
        ))}
      </ul>
    )
  }
  if (style === 'grouped') {
    // Sections without any below them share a list, so they don't each become a heading over nothing.
    const groups: { head?: q.SectionSummary; rows: q.SectionSummary[] }[] = []
    for (const s of sections) {
      const below = all.filter((x) => x.parentId === s.id)
      if (below.length) groups.push({ head: s, rows: below })
      else if (groups.length && !groups.at(-1)!.head) groups.at(-1)!.rows.push(s)
      else groups.push({ rows: [s] })
    }
    return (
      <div class="groups">
        {groups.map(({ head, rows }) => (
          <section>
            {head && <div class="group-head"><h2><a href={`/s/${head.slug}`}>{head.name}</a> {unread.has(head.id) && <New />}</h2>{head.description && <p class="meta">{head.description}</p>}</div>}
            <ul class="list sections">{rows.map(row)}</ul>
          </section>
        ))}
      </div>
    )
  }
  return <ul class="list sections">{sections.map(row)}</ul>
}

/** Topics in one of three ways. With sections, each topic says where it is. */
export async function topicList(forum: Forum, c: C, { topics, style, sections, toUnread, picking }: {
  topics: q.Topic[]; style: TopicStyle; sections?: q.Section[]; toUnread?: boolean
  /** With a box before each title, for moderators who do something with several. */
  picking?: boolean
}) {
  const db = forum.sql
  const ids = topics.map((x) => x.id)
  const [added, unread, more, tags] = await Promise.all([forum.ext.slot('topic.row', topics, slotContext(forum, c)), unreadOf(db, c.var.who.user?.id, ids), q.topicExtras(db, ids, style === 'cards'), tagsOf(db, ids)])
  const items = topics.map((x, i) => ({
    x, added: added[i]!, ...more.get(x.id)!, isNew: unread.has(x.id), tags: tags.get(x.id), section: sections?.find((s) => s.id === x.sectionId), href: toUnread ? `/unread/${x.id}` : q.topicPath(x),
  }))
  type Item = (typeof items)[number]
  const Title = ({ x, isNew, href, added }: Item) => (
    <h2>
      {picking && <Pick id={x.id} label={x.title} />}
      {x.pinned && <span class="flag" title={t('Pinned')}><Icon name="pin" /><span class="unseen">{t('Pinned')}</span></span>}
      {x.locked && <span class="flag" title={t('Locked')}><Icon name="lock" /><span class="unseen">{t('Locked')}</span></span>}
      <a href={href}>{x.title}</a> {isNew && !toUnread && <New href={`/unread/${x.id}`} />} <StateTag state={x.state} />{added.length > 0 && <span class="added">{added}</span>}
    </h2>
  )
  const Where = ({ section }: Item) => (section ? <><a class={`where ${section.colour && `colour-${section.colour}`}`} href={`/s/${section.slug}`}>{section.name}</a> </> : null)
  const Replies = ({ x }: Item) => <span class="replies" title={tn('{n} reply', '{n} replies', x.replyCount)}><Icon name="talk" /><span aria-hidden="true">{x.replyCount}</span><span class="unseen">{tn('{n} reply', '{n} replies', x.replyCount)}</span></span>

  if (style === 'cards') {
    return (
      <ul class="topic-cards">
        {items.map((i) => (
          <li class={i.isNew ? 'panel unread' : 'panel'}>
            {i.image && <a href={i.href} tabindex={-1} aria-hidden="true"><img src={i.image} alt="" loading="lazy" /></a>}
            <Title {...i} />
            {i.excerpt && <p>{i.excerpt}</p>}
            <Tags tags={i.tags} />
            <p class="meta"><Avatar name={i.x.author} src={i.avatar} /> <span><Author name={i.x.author} /> · <Time at={i.x.lastPostAt} /> <Where {...i} /></span> <Replies {...i} /></p>
          </li>
        ))}
      </ul>
    )
  }
  if (style === 'compact') {
    return (
      <ul class="list compact topics">
        {items.map((i) => (
          <li class={i.isNew ? 'unread' : undefined}>
            <div class="what"><Title {...i} /></div>
            <p class="meta"><Where {...i} /><Author name={i.lastAuthor} /> · <Time at={i.x.lastPostAt} /> <Replies {...i} /></p>
          </li>
        ))}
      </ul>
    )
  }
  return (
    <ul class="list topics">
      {items.map((i) => (
        <li class={i.isNew ? 'unread' : undefined}>
          <Avatar name={i.x.author} src={i.avatar} />
          <div class="what">
            <Title {...i} />
            <p class="meta"><Where {...i} />{t('Started by')} <Author name={i.x.author} /> · <Time at={i.x.createdAt} /></p>
            <Tags tags={i.tags} />
          </div>
          <Replies {...i} />
          <p class="last meta">
            {i.x.replyCount > 0 ? <><Avatar name={i.lastAuthor} src={i.lastAvatar} /><span><Author name={i.lastAuthor} /><br /><Time at={i.x.lastPostAt} /></span></> : <span>{t('No replies yet')}</span>}
          </p>
        </li>
      ))}
    </ul>
  )
}
