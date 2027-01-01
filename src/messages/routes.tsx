import { raw } from 'hono/html'
import { t } from '../core/i18n.ts'
import { isStaff } from '../core/permissions.ts'
import { pageOf } from '../forum/queries.ts'
import { renderBodies } from '../forum/render.ts'
import { createWriting, type Written } from '../forum/writing.tsx'
import { listIgnored } from '../members/ignores.ts'
import { MAX_BODY, NEWCOMER_POSTS } from '../moderation/check.ts'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Icon } from '../web/icons.tsx'
import { Author, Avatar, Field, Pager, Problem, Time } from '../web/parts.tsx'
import * as m from './queries.ts'

const MAX_PEOPLE = 20
const MAX_TITLE = 100
const SHOWN = 30
/** How many conversations a newcomer can start in a day. */
const NEWCOMER_STARTS = 3

export const nameOf = (x: Pick<m.Conversation, 'title' | 'others'>) =>
  x.title || x.others.map((o) => o.username).join(', ') || t('Everyone else has left')

/** Private messages between members. */
export function messageRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum
  const { handle, WriteForm } = createWriting(web)

  const mayWrite = (c: C) => !!c.var.who.user && c.var.who.can('message.send')
  const staff = (c: C) => isStaff(forum.permissions, forum.permissions.groupsOf(c.var.who.user!.groups))
  const Back = () => <nav class="crumbs" aria-label={t('Where you are')}><a href="/messages">{t('Messages')}</a></nav>

  app.get('/messages', async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    const page = web.pageNumber(c)
    const { list, total } = await m.listConversations(sql, user.id, page)
    if (page > 1 && page > pageOf(total)) return web.notFound(c)
    return web.page(c, t('Messages'), (
      <>
        <div class="heading"><h1>{t('Messages')}</h1>{mayWrite(c) && <a class="button" href="/messages/new"><Icon name="plus" />{t('New message')}</a>}</div>
        {list.length ? (
          <ul class="list topics">
            {list.map((x) => (
              <li class={x.isNew ? 'unread' : undefined}>
                <Avatar name={x.others[0]?.username ?? null} src={x.others[0]?.avatar ?? null} />
                <div class="what">
                  <h2><a href={`/messages/${x.id}`}>{nameOf(x)}</a> {x.isNew && <span class="tag new">{t('New')}</span>}</h2>
                  {x.title && <p class="meta">{t('With {names}', { names: x.others.map((o) => o.username).join(', ') || t('nobody any more') })}</p>}
                </div>
                <p class="meta"><Time at={x.lastAt} /></p>
              </li>
            ))}
          </ul>
        ) : <div class="empty-note"><Icon name="mail" /><p>{t('No messages yet. Only the people in a conversation can read it.')}</p></div>}
        <Pager path="/messages" page={page} pages={pageOf(total)} />
      </>
    ))
  })

  // A new conversation

  type Start = Written & { to?: string; about?: string }
  const startPage = (c: C, v: Start) => web.page(c, t('New message'), (
    <>
      <Back />
      <h1>{t('New message')}</h1>
      <WriteForm c={c} v={v} place={null} label={t('Message')} button={t('Send')} head={(
        <>
          <Field name="to" label={t('To')} value={v.to} required maxlength={700} autocomplete="off" help={t('Usernames, with commas between them.')} />
          <div class="tag-choices" data-choices="to"></div>
          <Field name="about" label={t('What is it about? (optional)')} value={v.about} maxlength={MAX_TITLE} />
        </>
      )} />
    </>
  ), v.problem ? 400 : 200)
  const mayNot = (c: C) => (c.var.who.user ? web.message(c, 403, t('You can’t write here'), t('Your account doesn’t have permission for this.')) : web.toSignIn(c))

  /** Why a text can't be sent. */
  const checkText = async (c: C, body: string, isNewcomer: () => Promise<boolean>) => {
    if (!body || body.length > MAX_BODY) return t('Write a message of at most 20,000 characters.')
    if (!web.limits.post.take(c.var.who.user!.id)) return t('You are posting very quickly. Wait a minute and try again.')
    const links = body.match(/https?:\/\/|www\./gi)?.length ?? 0
    if (links > forum.settings.all.newcomerLinks && (await isNewcomer())) return t('New members can’t send this many links in a private message.')
    return undefined
  }
  const newcomer = (c: C) => async () => !staff(c) && (await m.shownPosts(sql, c.var.who.user!.id)) < NEWCOMER_POSTS

  app.get('/messages/new', (c) => (mayWrite(c) ? startPage(c, { body: '', to: (c.req.query('to') ?? '').slice(0, 700) }) : mayNot(c)))
  app.post('/messages/new', async (c) => {
    if (!mayWrite(c)) return mayNot(c)
    const user = c.var.who.user!
    const f = await web.form(c)
    const v = { ...f.values('to', 'body'), about: f.get('about').replace(/\s+/g, ' ') }
    const other = await handle(c, f, { body: v.body }, null)
    if (other) return startPage(c, { ...v, ...other })
    const again = (problem: string) => startPage(c, { ...v, problem })

    const names = [...new Map(v.to.split(/[,\n]/).map((x) => x.trim().replace(/^@/, '')).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()]
    if (!names.length) return again(t('Write to whom it goes.'))
    if (names.length > MAX_PEOPLE) return again(t('A conversation can have at most {n} others.', { n: MAX_PEOPLE }))
    if (v.about.length > MAX_TITLE) return again(t('Use at most {n} characters to say what it is about.', { n: MAX_TITLE }))
    const found = await m.findRecipients(sql, names, user.id)
    const unknown = names.filter((x) => !found.some((p) => p.username.toLowerCase() === x.toLowerCase()))
    if (unknown.length) return again(t('There is no member called {names}.', { names: unknown.join(', ') }))
    if (found.some((p) => p.id === user.id)) return again(t('You can’t write to yourself. Leave your own name out.'))
    // Moderators have to be able to reach everyone.
    const closed = staff(c) ? [] : found.filter((p) => p.refuses)
    if (closed.length) return again(t('You can’t start a conversation with {names}.', { names: closed.map((p) => p.username).join(', ') }))
    const isNewcomer = newcomer(c)
    const problem = await checkText(c, v.body, isNewcomer)
    if (problem) return again(problem)
    if ((await isNewcomer()) && (await m.startedToday(sql, user.id)) >= NEWCOMER_STARTS) return again(t('New members can start {n} conversations a day. Try again tomorrow.', { n: NEWCOMER_STARTS }))
    if (!web.limits.conversation.take(user.id)) return again(t('You have started many conversations. Wait an hour and try again.'))
    const id = await m.start(sql, { authorId: user.id, to: found.map((p) => p.id), title: v.about, body: v.body })
    await forum.notices.messaged(id, user.id, 1).catch((err) => forum.report('notifications', err))
    return c.redirect(`/messages/${id}`, 303)
  })

  // A conversation

  const conversationPage = async (c: C, x: m.Conversation, v: Written = { body: '' }) => {
    const user = c.var.who.user!
    const before = /^[1-9]\d{0,8}$/.test(c.req.query('before') ?? '') ? Number(c.req.query('before')) : null
    const [messages, ignored] = await Promise.all([m.listMessages(sql, x.id, before, SHOWN), listIgnored(sql, user.id)])
    if (!messages.length && before) return web.notFound(c)
    const bodies = await renderBodies(sql, messages.map((p) => p.body))
    const unwanted = new Set(ignored.map((p) => p.id))
    const fresh = messages.find((p) => p.number > x.readNumber && p.authorId !== user.id)
    if (!before) await m.markSeen(sql, x.id, user.id, messages.at(-1)?.number ?? x.lastNumber)
    return web.page(c, nameOf(x), (
      <>
        <Back />
        <h1>{nameOf(x)}</h1>
        <div class="topic-bar">
          <span class="people"><span class="meta">{t('Between you and')}</span> {x.others.length ? x.others.map((p) => <span class="by"><Avatar name={p.username} src={p.avatar} /><Author name={p.username} /></span>) : t('nobody any more')}</span>
          <form method="post" action={`/messages/${x.id}/leave`}><button class="button quiet">{t('Leave')}</button></form>
        </div>
        {messages.length > 0 && messages[0]!.number > 1 && <p><a href={`/messages/${x.id}?before=${messages[0]!.number}`}>{t('Older messages')}</a></p>}
        <div class="posts" data-live={before ? undefined : `conversation=${x.id}`} data-new={t('New messages')}>
        {messages.map((p, i) => (
          <>
            {p === fresh && messages[0] !== p && <p class="since">{t('New since your last visit')}</p>}
            <article class={p.authorId === user.id ? 'post own' : 'post'} id={`message-${p.number}`}>
              <header>
                <span class="by"><Avatar name={p.author} src={p.avatar} /><Author name={p.author} /></span>
                <span class="meta"><Time at={p.createdAt} /></span>
              </header>
              {p.authorId && unwanted.has(p.authorId)
                ? <details class="ignored"><summary>{t('You ignore {name}. Show what they wrote', { name: p.author! })}</summary><div class="body">{raw(bodies[i]!)}</div></details>
                : <div class="body">{raw(bodies[i]!)}</div>}
              {p.authorId !== user.id && <footer><div class="tools"><a href={`/messages/report/${p.id}`}>{t('Report')}</a></div></footer>}
            </article>
          </>
        ))}
        </div>
        {before ? <p><a href={`/messages/${x.id}`}>{t('To the newest messages')}</a></p>
          : mayWrite(c) && x.others.length > 0 && <WriteForm c={c} v={v} id="reply" action={`/messages/${x.id}`} place={null} label={t('Your message')} button={t('Send')} />}
      </>
    ), v.problem ? 400 : 200)
  }
  const mine = async (c: C) => (c.var.who.user ? m.findConversation(sql, c.req.param('id')!, c.var.who.user.id) : null)

  app.get(`/messages/:id${ID}`, async (c) => {
    if (!c.var.who.user) return web.toSignIn(c)
    const x = await mine(c)
    return x ? conversationPage(c, x) : web.notFound(c)
  })
  app.post(`/messages/:id${ID}`, async (c) => {
    const x = await mine(c)
    if (!x) return web.notFound(c)
    if (!mayWrite(c)) return mayNot(c)
    const user = c.var.who.user!
    const f = await web.form(c)
    const body = f.get('body')
    const other = await handle(c, f, { body }, null)
    if (other) return conversationPage(c, x, other)
    const problem = !x.others.length ? t('Everyone else has left')
      : x.others.length === 1 && !staff(c) && (await listIgnored(sql, x.others[0]!.id)).some((p) => p.id === user.id) ? t('You can’t write to {name} any more.', { name: x.others[0]!.username })
      : await checkText(c, body, newcomer(c))
    if (problem) return conversationPage(c, x, { body, problem })
    const number = await m.send(sql, x.id, user.id, body)
    if (number === null) return web.notFound(c)
    await forum.notices.messaged(x.id, user.id, number).catch((err) => forum.report('notifications', err))
    return c.redirect(`/messages/${x.id}#message-${number}`, 303)
  })
  app.post(`/messages/:id${ID}/leave`, async (c) => {
    const x = await mine(c)
    if (!x) return web.notFound(c)
    if (!(await web.form(c)).has('sure')) return web.page(c, t('Leave this conversation'), (
      <>
        <h1>{t('Leave this conversation')}</h1>
        <p>{t('You can’t read it any more or come back to it. What you wrote stays with the others.')}{!x.others.length && ` ${t('You are the last one, so it is deleted.')}`}</p>
        <form method="post" class="row"><button class="button" name="sure" value="yes">{t('Leave')}</button> <a href={`/messages/${x.id}`}>{t('Cancel')}</a></form>
      </>
    ))
    await m.leave(sql, x.id, c.var.who.user!.id)
    return c.redirect('/messages', 303)
  })

  // Telling the moderators

  const reportPage = async (c: C, problem?: string) => {
    const { user } = c.var.who
    const message = user && (await m.findMessage(sql, c.req.param('id')!, user.id))
    if (!message || message.authorId === user.id) return web.notFound(c)
    return web.page(c, t('Report a message'), (
      <>
        <h1>{t('Report a message')}</h1>
        <p>{t('The moderators then see this one message from {name}, and nothing else of the conversation.', { name: message.author ?? t('Deleted member') })}</p>
        <Problem text={problem} />
        <form method="post" class="stack">
          <Field name="reason" label={t('What is wrong with it?')} rows={4} required maxlength={1000} />
          <button>{t('Send')}</button>
        </form>
        <p><a href={`/messages/${message.conversationId}`}>{t('Cancel')}</a></p>
      </>
    ), problem ? 400 : 200)
  }
  app.get(`/messages/report/:id${ID}`, (c) => reportPage(c))
  app.post(`/messages/report/:id${ID}`, async (c) => {
    const { user } = c.var.who
    const message = user && (await m.findMessage(sql, c.req.param('id'), user.id))
    if (!message || message.authorId === user.id) return web.notFound(c)
    const reason = (await web.form(c)).get('reason')
    if (!reason || reason.length > 1000) return reportPage(c, t('Give a reason of at most 1,000 characters.'))
    if (!web.limits.report.take(user.id)) return web.tooMany(c)
    await m.addReport(sql, message.id, user.id, reason)
    return web.message(c, 200, t('Thank you'), t('The moderators will look at it.'))
  })
  app.post(`/messages/report/:id${ID}/close`, async (c) => {
    const { user, can } = c.var.who
    if (!user || !can('members.warn')) return web.notFound(c)
    await sql.begin(async (tx) => {
      const [closed] = await m.closeReport(tx, c.req.param('id'))
      if (closed) await tx`INSERT INTO moderation_log (actor_id, action, subject, user_id) VALUES (${user.id}, 'dismiss-message', ${closed.username ?? t('Deleted member')}, ${closed.id})`
    })
    return c.redirect('/moderation/reports', 303)
  })
}
