import { raw } from 'hono/html'
import { inLanguage, t } from '../core/i18n.ts'
import { mailReady } from '../core/mail.ts'
import { renderBodies } from '../forum/render.ts'
import { visiblePost, visibleSection, visibleTopic } from '../forum/access.ts'
import { findFirstPost, postPath, topicPath } from '../forum/queries.ts'
import { deleteMember } from '../members/data.ts'
import { findMember } from '../members/queries.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Author, Check, Field, Notice, Problem, Time } from '../web/parts.tsx'
import { countReported, listReported } from '../messages/queries.ts'
import { MAX_TITLE } from './check.ts'
import { Act, Pick, PickBar, picked } from './parts.tsx'
import * as m from './queries.ts'

const MAX_REASON = 1000
/** The number of a topic in its address. */
const topicIn = (address: string) => /(?:^|\/t\/)([1-9]\d{0,17})(?:$|[/?#])/.exec(address)?.[1]

/** Reports, the moderators' page, and what moderators do to topics, posts and members. */
export function moderationRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  // Reports

  const reportPage = async (c: C, id: string, problem?: string) => {
    const found = await visiblePost(forum, c, id)
    if (!found || found.post.authorId === c.var.who.user!.id) return web.notFound(c)
    return web.page(c, t('Report a post'), (
      <>
        <h1>{t('Report a post')}</h1>
        <p>{t('Written by')} <Author name={found.post.author} /> {t('in')} <a href={postPath(found.topic, found.post.number)}>{found.topic.title}</a></p>
        <Problem text={problem} />
        <form method="post" class="stack">
          <Field name="reason" label={t('What is wrong with it?')} rows={4} required maxlength={MAX_REASON} help={t('Only the moderators see this, with your name.')} />
          <button>{t('Send report')}</button>
        </form>
      </>
    ), problem ? 400 : 200)
  }
  app.get(`/posts/:id${ID}/report`, (c) => (c.var.who.user ? reportPage(c, c.req.param('id')) : web.toSignIn(c)))
  app.post(`/posts/:id${ID}/report`, async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const found = await visiblePost(forum, c, c.req.param('id'))
    if (!found || found.post.authorId === user.id) return web.notFound(c)
    const reason = (await web.form(c)).get('reason')
    if (!reason || reason.length > MAX_REASON) return reportPage(c, found.post.id, t('Tell the moderators what is wrong, in at most 1,000 characters.'))
    if (!web.limits.report.take(user.id)) return web.tooMany(c)
    await m.addReport(sql, found.post.id, user.id, reason)
    return web.message(c, 200, t('Thank you'), t('The moderators will look at it.'))
  })

  /** An address that stays right when a topic is merged or moved. */
  app.get(`/posts/:id${ID}`, async (c) => {
    const found = await visiblePost(forum, c, c.req.param('id'))
    return found ? c.redirect(postPath(found.topic, found.post.number)) : web.notFound(c)
  })

  // Posts

  const moderatedPost = async (c: C) => {
    const found = await visiblePost(forum, c, c.req.param('id')!)
    return found?.reader.moderator ? found : null
  }
  const show = async (c: C, { topic, post }: NonNullable<Awaited<ReturnType<typeof visiblePost>>>, action: 'show' | 'hide') => {
    const first = await m.setState(sql, c.var.who.user!.id, topic, post, action === 'show' ? 'shown' : 'hidden')
    // So they look again and find it gone.
    if (action === 'hide') forum.engines.changed(topic)
    // Extensions hear about it now, as if it had just been written.
    const now = first && (await visiblePost(forum, c, post.id))
    if (!now) return
    await forum.announce(now.topic, now.post)
    await forum.notices.approved(now.topic, now.post)
  }
  app.post(`/posts/:id${ID}/moderate`, async (c) => {
    const found = await moderatedPost(c)
    if (!found) return web.notFound(c)
    const { topic, post } = found
    const actor = c.var.who.user!.id
    const f = await web.form(c)
    const action = f.get('action')
    if (action === 'show' || action === 'hide') await show(c, found, action)
    else if (action === 'dismiss') await m.dismissReports(sql, actor, topic, post)
    else return web.notFound(c)
    return c.redirect(f.get('back') ? web.localPath(f.get('back')) : postPath(topic, post.number), 303)
  })
  app.get(`/posts/:id${ID}/delete`, async (c) => {
    const found = c.var.who.isAdmin ? await moderatedPost(c) : null
    if (!found) return web.notFound(c)
    const { topic, post } = found
    return web.page(c, t('Delete for good'), (
      <>
        <h1>{t('Delete for good')}</h1>
        <p>{post.number === 1
          ? t('This deletes the topic “{title}” with all its replies.', { title: topic.title })
          : t('This deletes one reply in “{title}”.', { title: topic.title })} {t('It can’t be undone. Hiding it keeps it out of sight as well.')}</p>
        <form method="post" class="row"><button class="button">{t('Delete for good')}</button> <a href={postPath(topic, post.number)}>{t('Cancel')}</a></form>
      </>
    ))
  })
  app.post(`/posts/:id${ID}/delete`, async (c) => {
    const found = c.var.who.isAdmin ? await moderatedPost(c) : null
    if (!found) return web.notFound(c)
    const { topic, post, section } = found
    await m.remove(sql, c.var.who.user!.id, topic, post)
    return c.redirect(post.number === 1 ? `/s/${section.slug}` : topicPath(topic), 303)
  })

  // Topics

  app.post(`/t/:id${ID}/moderate`, async (c) => {
    const found = await visibleTopic(forum, c, c.req.param('id'))
    if (!found?.reader.moderator) return web.notFound(c)
    const { topic } = found
    const { user, can } = c.var.who
    const actor = user!.id
    const no = (text: string) => web.message(c, 400, t('That didn’t work'), text)
    const f = await web.form(c)
    switch (f.get('action')) {
      case 'pin': case 'unpin': await m.setFlag(sql, actor, topic, 'pinned', f.get('action') === 'pin'); break
      case 'lock': case 'unlock': await m.setFlag(sql, actor, topic, 'locked', f.get('action') === 'lock'); break
      case 'move': {
        const id = f.get('section')
        const to = /^[1-9]\d{0,17}$/.test(id) ? await visibleSection(forum, c, { id }) : null
        if (!to || !can('topic.create', to.id)) return no(t('Choose a section where you may start topics.'))
        if (to.id !== topic.sectionId) await m.moveTopic(sql, actor, topic, to)
        break
      }
      case 'merge': {
        const id = topicIn(f.get('into'))
        const into = id && id !== topic.id ? await visibleTopic(forum, c, id) : null
        if (!into?.reader.moderator) return no(t('Paste the address of another topic that you moderate.'))
        if (!(await m.mergeTopics(sql, actor, topic, into.topic))) return no(t('Both topics must be visible to everyone. Approve or show them first.'))
        return c.redirect(topicPath(into.topic), 303)
      }
      default: return web.notFound(c)
    }
    return c.redirect(topicPath(topic), 303)
  })

  // Several at once. Every one is checked and logged by itself.

  const no = (c: C, text: string) => web.message(c, 400, t('That didn’t work'), text)
  const nothing = (c: C) => no(c, t('Pick something first.'))
  const placeFor = async (c: C, id: string) => {
    const to = /^[1-9]\d{0,17}$/.test(id) ? await visibleSection(forum, c, { id }) : null
    return to && c.var.who.can('topic.create', to.id) ? to : null
  }
  app.post('/s/:slug/moderate', async (c) => {
    const section = await visibleSection(forum, c, { slug: c.req.param('slug') })
    if (!section || !web.moderated(c).includes(section.id)) return web.notFound(c)
    const f = await web.form(c)
    const actor = c.var.who.user!.id
    const action = f.get('action')
    const ids = picked(f)
    if (!ids.length) return nothing(c)
    const to = action === 'move' ? await placeFor(c, f.get('section')) : null
    if (action === 'move' && !to) return no(c, t('Choose a section where you may start topics.'))
    for (const id of ids) {
      const found = await visibleTopic(forum, c, id)
      // It can have been moved or deleted since the page was made.
      if (found?.section.id !== section.id) continue
      const { topic } = found
      if (action === 'pin' || action === 'unpin') { if (topic.pinned !== (action === 'pin')) await m.setFlag(sql, actor, topic, 'pinned', action === 'pin') }
      else if (action === 'lock' || action === 'unlock') { if (topic.locked !== (action === 'lock')) await m.setFlag(sql, actor, topic, 'locked', action === 'lock') }
      else if (action === 'hide' || action === 'show') {
        const post = await findFirstPost(sql, topic.id)
        if (post) await show(c, { ...found, post }, action)
      } else if (to) { if (to.id !== topic.sectionId) await m.moveTopic(sql, actor, topic, to) }
      else return web.notFound(c)
    }
    return c.redirect(`/s/${section.slug}?pick&page=${web.pageNumber(c)}`, 303)
  })

  app.post(`/t/:id${ID}/posts`, async (c) => {
    const found = await visibleTopic(forum, c, c.req.param('id'))
    if (!found?.reader.moderator) return web.notFound(c)
    const { topic } = found
    const f = await web.form(c)
    const actor = c.var.who.user!.id
    const action = f.get('action')
    const ids = picked(f)
    if (!ids.length) return nothing(c)
    if (action === 'hide' || action === 'show') {
      for (const id of ids) {
        const one = await visiblePost(forum, c, id)
        if (one?.topic.id === topic.id) await show(c, one, action)
      }
      return c.redirect(`${topicPath(topic)}?pick&page=${web.pageNumber(c)}`, 303)
    }
    const first = await findFirstPost(sql, topic.id)
    if (first && ids.includes(first.id)) return no(c, t('The first post stays with its topic. Move or merge the whole topic instead.'))
    const changed = () => no(c, t('Both topics must be visible to everyone, and so must the first post you pick for a new topic.'))
    if (action === 'move') {
      const id = topicIn(f.get('into'))
      const into = id && id !== topic.id ? await visibleTopic(forum, c, id) : null
      if (!into?.reader.moderator) return no(c, t('Paste the address of another topic that you moderate.'))
      return (await m.movePosts(sql, actor, topic, ids, into.topic)) ? c.redirect(topicPath(into.topic), 303) : changed()
    }
    if (action !== 'split') return web.notFound(c)
    const title = f.get('title').replace(/\s+/g, ' ')
    if (!title || title.length > MAX_TITLE) return no(c, t('Give the new topic a title of at most {n} characters.', { n: MAX_TITLE }))
    const to = await placeFor(c, f.get('section'))
    if (!to) return no(c, t('Choose a section where you may start topics.'))
    const id = await m.movePosts(sql, actor, topic, ids, { title, sectionId: to.id })
    return id ? c.redirect(topicPath({ id, title }), 303) : changed()
  })

  app.post('/moderation/posts', async (c) => {
    if (!web.moderated(c).length) return web.notFound(c)
    const f = await web.form(c)
    const action = f.get('action')
    const ids = picked(f)
    if (!ids.length) return nothing(c)
    for (const id of ids) {
      const found = await visiblePost(forum, c, id)
      if (!found?.reader.moderator) continue
      if (action === 'show' || action === 'hide') await show(c, found, action)
      else if (action === 'dismiss') await m.dismissReports(sql, c.var.who.user!.id, found.topic, found.post)
      else return web.notFound(c)
    }
    return c.redirect(f.get('back') === 'reports' ? '/moderation/reports' : '/moderation', 303)
  })

  // The moderators' page

  const tabs = (c: C, open: { waiting: number; reports: number }) => (
    <>
      <h1>{t('Moderation')}</h1>
      <nav class="tabs" aria-label={t('Moderation')}>
        {([['/moderation', t('Waiting ({n})', { n: open.waiting })], ['/moderation/reports', t('Reports ({n})', { n: open.reports })], ['/moderation/log', t('Log')]] as const)
          .map(([href, label]) => <a href={href} aria-current={c.req.path === href ? 'page' : undefined}>{label}</a>)}
        {forum.ext.links('moderation', c.var.who.can).map((l) => <a href={l.href}>{l.label}</a>)}
      </nav>
    </>
  )
  /** What is open in these sections, and the private messages that were reported for those who can warn members. */
  const counted = async (c: C, sections: string[]) => {
    const open = await m.countOpen(sql, sections)
    return c.var.who.can('members.warn') ? { ...open, reports: open.reports + (await countReported(sql)) } : open
  }
  const queue = async (c: C, kind: 'waiting' | 'reports') => {
    const sections = web.moderated(c)
    if (!sections.length && !c.var.who.can('members.warn')) return web.notFound(c)
    const messages = kind === 'reports' && c.var.who.can('members.warn') ? await listReported(sql) : []
    const said = await renderBodies(sql, messages.map((x) => x.body))
    const [open, list] = await Promise.all([counted(c, sections), (kind === 'waiting' ? m.listWaiting : m.listReported)(sql, sections)])
    const bodies = await renderBodies(sql, list.map((x) => x.body))
    const back = c.req.path
    const warn = c.var.who.can('members.warn')
    return web.page(c, t('Moderation'), (
      <>
        {tabs(c, open)}
        {list.length > 1 && (
          <PickBar action="/moderation/posts">
            <input type="hidden" name="back" value={kind} />
            <div class="row">
              {kind === 'waiting' ? <button class="button" name="action" value="show">{t('Approve')}</button> : <button class="button" name="action" value="dismiss">{t('Nothing wrong')}</button>}
              <button class="button quiet" name="action" value="hide">{t('Hide')}</button>
            </div>
          </PickBar>
        )}
        {!list.length && !messages.length && <p>{kind === 'waiting' ? t('Nothing is waiting.') : t('There are no open reports.')}</p>}
        {list.map((x, i) => (
          <article class="post">
            <header>
              <span>{list.length > 1 && <Pick id={x.id} label={x.title} />} <Author name={x.author} /> {t('in')} <a href={`/posts/${x.id}`}>{x.title}</a> <span class="meta">({x.section})</span></span>
              <span class="meta"><Time at={x.createdAt} /></span>
            </header>
            {kind === 'waiting'
              ? x.reason && <p class="why">{x.reason}</p>
              : <ul class="why">{x.reports.map((r) => <li><Author name={r.reporter} />: {r.reason}</li>)}</ul>}
            <div class="body">{raw(bodies[i]!)}</div>
            <div class="under tools">
              {kind === 'waiting' ? <Act id={x.id} action="show" label={t('Approve')} back={back} /> : <Act id={x.id} action="dismiss" label={t('Nothing wrong')} back={back} />}
              <Act id={x.id} action="hide" label={x.number === 1 ? t('Hide topic') : t('Hide')} back={back} />
              {warn && x.author && <><a href={`/u/${encodeURIComponent(x.author)}/moderate`}>{t('Warn')}</a> <a href={`/u/${encodeURIComponent(x.author)}/spammer`}>{t('Spammer')}</a></>}
            </div>
          </article>
        ))}
        {messages.map((x, i) => (
          <article class="post">
            <header><span><Author name={x.author} /> {t('in a private message')}</span><span class="meta"><Time at={x.createdAt} /></span></header>
            <ul class="why">{x.reports.map((r) => <li><Author name={r.reporter} />: {r.reason}</li>)}</ul>
            <div class="body">{raw(said[i]!)}</div>
            <div class="under tools">
              <form method="post" action={`/messages/report/${x.id}/close`}><button class="link">{t('Close the report')}</button></form>
              {x.author && <><a href={`/u/${encodeURIComponent(x.author)}/moderate`}>{t('Warn')}</a> <a href={`/u/${encodeURIComponent(x.author)}/spammer`}>{t('Spammer')}</a></>}
            </div>
          </article>
        ))}
        {list.length === 50 && <p class="meta">{t('These are the oldest 50. The next ones show when they are done.')}</p>}
      </>
    ))
  }
  app.get('/moderation', (c) => queue(c, 'waiting'))
  app.get('/moderation/reports', (c) => queue(c, 'reports'))

  const actionName = (a: m.Action) => ({
    approve: t('approved a post in'), hide: t('hid a post in'), show: t('showed a post again in'), delete: t('deleted a post in'),
    pin: t('pinned'), unpin: t('unpinned'), lock: t('locked'), unlock: t('unlocked'), move: t('moved'), merge: t('merged another topic into'),
    edit: t('edited a post in'), withdraw: t('deleted their own post in'), dismiss: t('closed a report in'), warn: t('warned'), suspend: t('suspended'), unsuspend: t('ended the suspension of'), remove: t('deleted the account of'),
    'dismiss-message': t('closed a report about a private message from'), 'two-step-off': t('turned off two-step sign-in for'),
    rename: t('changed the username of'), 'email-change': t('changed the email address of'), spammer: t('removed as a spammer:'),
    split: t('moved posts to the new topic'), 'move-posts': t('moved posts into'),
    extension: t('changed something in'),
  })[a]
  app.get('/moderation/log', async (c) => {
    const sections = web.moderated(c)
    if (!sections.length && !c.var.who.can('members.warn')) return web.notFound(c)
    const before = /^[1-9]\d{0,17}$/.exec(c.req.query('before') ?? '')?.[0] ?? null
    const [open, list] = await Promise.all([counted(c, sections), m.listLog(sql, sections, c.var.who.can('members.warn'), before)])
    return web.page(c, t('Moderation'), (
      <>
        {tabs(c, open)}
        {list.length ? (
          <ul class="list">
            {list.map((l) => (
              <li>
                <div>
                  <Author name={l.actor} /> {actionName(l.action)}{' '}
                  {l.topicId ? <a href={`/t/${l.topicId}`}>{l.subject}</a> : m.memberActions.includes(l.action) && l.username ? <Author name={l.username} /> : l.subject}
                  {l.detail && <p class="meta">{l.detail}</p>}
                </div>
                <p class="meta"><Time at={l.at} exact /></p>
              </li>
            ))}
          </ul>
        ) : <p>{t('Nothing here yet.')}</p>}
        {list.length === 50 && <p><a href={`/moderation/log?before=${list.at(-1)!.id}`}>{t('Older')}</a></p>}
      </>
    ))
  })

  // Members

  /** The member, when the person asking may warn them. Nobody can warn admins, and only admins can warn others who warn. */
  const warnable = async (c: C) => {
    const { user, can, isAdmin } = c.var.who
    if (!user || !can('members.warn')) return null
    const member = await findMember(sql, { username: c.req.param('username')! })
    if (!member || member.id === user.id) return null
    const { permissions } = forum
    const added = await sql<{ id: string }[]>`SELECT group_id AS id FROM user_groups WHERE user_id = ${member.id}`
    const groups = permissions.groupsOf(added.map((g) => g.id))
    if (groups.some((g) => g.system === 'admins') || (!isAdmin && permissions.can(groups, 'members.warn'))) return null
    return member
  }
  const lengths = () => [['0', t('Only a warning')], ['1', t('A day')], ['3', t('3 days')], ['7', t('A week')], ['30', t('30 days')], ['forever', t('Until someone ends it')]] as const
  const memberPage = async (c: C, problem?: string, reason?: string) => {
    const member = await warnable(c)
    if (!member) return web.notFound(c)
    const [warnings, until] = await Promise.all([m.listWarnings(sql, member.id), m.suspensionOf(sql, member.id)])
    return web.page(c, member.username, (
      <>
        <h1>{t('Warn or suspend {username}', { username: member.username })}</h1>
        <Problem text={problem} />
        {!problem && c.req.query('saved') !== undefined && <Notice text={t('Saved.')} />}
        {until && (
          <form method="post" action={`/u/${encodeURIComponent(member.username)}/unsuspend`} class="row">
            <span>{until >= m.FOREVER ? t('Suspended until someone ends it.') : <>{t('Suspended until')} <Time at={until} />.</>}</span>
            <button class="link">{t('End the suspension')}</button>
          </form>
        )}
        <form method="post" class="stack">
          <Field name="reason" label={t('Reason')} rows={4} value={reason} required maxlength={MAX_REASON} help={t('The member sees this, but not who wrote it.')} />
          <label for="length">{t('Suspend for')}</label>
          <select id="length" name="length">{lengths().map(([value, label]) => <option value={value}>{label}</option>)}</select>
          <p class="meta">{t('Someone who is suspended can read but not write.')}</p>
          <Check name="hide" label={t('Hide everything they wrote in the sections you moderate')} checked={false} />
          <p class="meta">{t('For spam. Each post has to be shown again by itself if you change your mind.')}</p>
          {member.avatar && <Check name="picture" label={t('Remove their picture')} checked={false} />}
          <button>{t('Save')}</button>
        </form>
        <p><a href={`/u/${encodeURIComponent(member.username)}/spammer`}>{t('Remove as a spammer')}</a></p>
        <h2>{t('Earlier warnings')}</h2>
        {warnings.length ? <ul>{warnings.map((w) => <li><Time at={w.createdAt} />: {w.reason}</li>)}</ul> : <p>{t('None yet.')}</p>}
      </>
    ), problem ? 400 : 200)
  }
  app.get('/u/:username/moderate', async (c) =>
    !c.var.who.can('members.warn') || (await warnable(c)) ? memberPage(c)
      : web.message(c, 403, t('You can’t warn this member'), t('Admins can’t be warned, and only admins can warn moderators.')))
  app.post('/u/:username/moderate', async (c) => {
    const member = await warnable(c)
    if (!member) return web.notFound(c)
    const f = await web.form(c)
    const reason = f.get('reason')
    const length = f.get('length')
    if (!reason || reason.length > MAX_REASON) return memberPage(c, t('Give a reason of at most 1,000 characters.'), reason)
    if (!lengths().some(([value]) => value === length)) return memberPage(c, t('Choose how long.'), reason)
    const until = length === '0' ? null : length === 'forever' ? m.FOREVER : new Date(Date.now() + Number(length) * 86_400_000)
    await m.warn(sql, c.var.who.user!.id, member, { reason, until, hideIn: f.has('hide') ? web.moderated(c) : [], picture: f.has('picture') })
    if (mailReady(forum.settings.all)) {
      const [row] = await sql<{ email: string; language: string | null }[]>`SELECT email, language FROM users WHERE id = ${member.id}`
      const { name } = forum.settings.all
      await inLanguage(row!.language, () => forum.mail({
        to: row!.email,
        subject: until ? t('You are suspended at {name}', { name }) : t('A warning from the moderators at {name}', { name }),
        text: `${reason}\n\n${until ? t('You can read but not write for now.') + '\n\n' : ''}${t('See your account: {url}', { url: `${forum.config.origin}/account` })}`,
      }))
    }
    return c.redirect(`/u/${encodeURIComponent(member.username)}/moderate?saved`, 303)
  })
  /** Everything about a spammer in one step. */
  const spammerPage = async (c: C, problem?: string) => {
    const member = await warnable(c)
    if (!member) return web.notFound(c)
    const n = await m.countWritten(sql, member.id)
    return web.page(c, t('Remove a spammer'), (
      <>
        <h1>{t('Remove {username} as a spammer', { username: member.username })}</h1>
        <Problem text={problem} />
        <p>{t('Topics: {topics}. Replies: {replies}. Private messages: {messages}. Joined', n)} <Time at={member.createdAt} />.</p>
        <form method="post" class="stack">
          <p>{t('This suspends them for good, hides everything they wrote where you moderate, with the topics they started, removes their picture and deletes their private messages.')}</p>
          {c.var.who.isAdmin && (
            <>
              <Check name="delete" label={t('Delete the account and everything for good instead')} checked={false} />
              <p class="meta">{t('Their email address can’t be used to sign up again. This can’t be undone.')}</p>
            </>
          )}
          <button>{t('Remove the spammer')}</button>
        </form>
        <p><a href={`/u/${encodeURIComponent(member.username)}/moderate`}>{t('Warn or suspend instead')}</a></p>
      </>
    ), problem ? 400 : 200)
  }
  app.get('/u/:username/spammer', (c) => spammerPage(c))
  app.post('/u/:username/spammer', async (c) => {
    const member = await warnable(c)
    if (!member) return web.notFound(c)
    const actorId = c.var.who.user!.id
    if (c.var.who.isAdmin && (await web.form(c)).has('delete')) await deleteMember(forum, member, { posts: true, spam: true, actorId })
    else await m.warn(sql, actorId, member, { reason: inLanguage(null, () => t('Spam')), until: m.FOREVER, hideIn: web.moderated(c), picture: true, spam: true })
    return web.message(c, 200, t('Done'), t('The spammer is removed.'))
  })
  app.post('/u/:username/unsuspend', async (c) => {
    const member = await warnable(c)
    if (!member) return web.notFound(c)
    if (await m.suspensionOf(sql, member.id)) await m.endSuspension(sql, c.var.who.user!.id, member)
    return c.redirect(`/u/${encodeURIComponent(member.username)}/moderate?saved`, 303)
  })
  app.post('/account/warnings', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    await m.markWarningsRead(sql, user.id)
    return c.redirect('/account', 303)
  })
}
