import { raw } from 'hono/html'
import { inLanguage, t } from '../core/i18n.ts'
import { mailReady } from '../core/mail.ts'
import { renderBodies } from '../forum/render.ts'
import { visiblePost, visibleSection, visibleTopic } from '../forum/access.ts'
import { postPath, topicPath } from '../forum/queries.ts'
import { findMember } from '../members/queries.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Author, Check, Field, Notice, Problem, Time } from '../web/parts.tsx'
import { countReported, listReported } from '../messages/queries.ts'
import { Act } from './parts.tsx'
import * as m from './queries.ts'

const MAX_REASON = 1000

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
  app.post(`/posts/:id${ID}/moderate`, async (c) => {
    const found = await moderatedPost(c)
    if (!found) return web.notFound(c)
    const { topic, post } = found
    const actor = c.var.who.user!.id
    const f = await web.form(c)
    const action = f.get('action')
    if (action === 'show') {
      const first = await m.setState(sql, actor, topic, post, 'shown')
      if (first) {
        // Extensions hear about it now, as if it had just been written.
        const now = await visiblePost(forum, c, post.id)
        if (now) {
          await forum.announce(now.topic, now.post)
          await forum.notices.approved(now.topic, now.post)
        }
      }
    } else if (action === 'hide') await m.setState(sql, actor, topic, post, 'hidden')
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
        const id = /(?:^|\/t\/)([1-9]\d{0,17})(?:$|[/?#])/.exec(f.get('into'))?.[1]
        const into = id && id !== topic.id ? await visibleTopic(forum, c, id) : null
        if (!into?.reader.moderator) return no(t('Paste the address of another topic that you moderate.'))
        if (!(await m.mergeTopics(sql, actor, topic, into.topic))) return no(t('Both topics must be visible to everyone. Approve or show them first.'))
        return c.redirect(topicPath(into.topic), 303)
      }
      default: return web.notFound(c)
    }
    return c.redirect(topicPath(topic), 303)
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
        {!list.length && !messages.length && <p>{kind === 'waiting' ? t('Nothing is waiting.') : t('There are no open reports.')}</p>}
        {list.map((x, i) => (
          <article class="post">
            <header>
              <span><Author name={x.author} /> {t('in')} <a href={`/posts/${x.id}`}>{x.title}</a> <span class="meta">({x.section})</span></span>
              <span class="meta"><Time at={x.createdAt} /></span>
            </header>
            {kind === 'waiting'
              ? x.reason && <p class="why">{x.reason}</p>
              : <ul class="why">{x.reports.map((r) => <li><Author name={r.reporter} />: {r.reason}</li>)}</ul>}
            <div class="body">{raw(bodies[i]!)}</div>
            <div class="under tools">
              {kind === 'waiting' ? <Act id={x.id} action="show" label={t('Approve')} back={back} /> : <Act id={x.id} action="dismiss" label={t('Nothing wrong')} back={back} />}
              <Act id={x.id} action="hide" label={x.number === 1 ? t('Hide topic') : t('Hide')} back={back} />
              {warn && x.author && <a href={`/u/${encodeURIComponent(x.author)}/moderate`}>{t('Warn')}</a>}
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
              {x.author && <a href={`/u/${encodeURIComponent(x.author)}/moderate`}>{t('Warn')}</a>}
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
                  {l.topicId ? <a href={`/t/${l.topicId}`}>{l.subject}</a> : ['warn', 'suspend', 'unsuspend', 'dismiss-message', 'two-step-off'].includes(l.action) && l.username ? <Author name={l.username} /> : l.subject}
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
