import { createHash } from 'node:crypto'
import PostalMime, { type Email } from 'postal-mime'
import { sameSecret } from '../core/crypto.ts'
import type { Forum } from '../core/forum.ts'
import { everyLanguage, inLanguage, t } from '../core/i18n.ts'
import { createLimiter } from '../core/limit.ts'
import { readMailbox } from '../core/pop3.ts'
import type { Settings } from '../core/settings.ts'
import { mayReply, visibleTopic } from '../forum/access.ts'
import { checkWritten } from '../moderation/check.ts'
import { findAccount, type Account } from './queries.ts'

// Answering a notification by email. Each one has its own address to answer to, which says who it was sent to and about which
// topic, and can't be made up. The sender also has to be the member, because people forward emails with that address in them.

/** How long an address works. */
const DAYS = 60
const today = () => Math.floor(Date.now() / 86_400_000)

export const mailInReady = (s: Settings) => !!(s.inHost && s.inUser && s.inAddress)

const keyOf = (forum: Forum, text: string) => forum.vault.mac(`reply ${text}`).slice(0, 20)
/** reply@example.com becomes reply+12-345-20819-….@example.com. */
export function replyAddress(forum: Forum, userId: string, topicId: string): string | undefined {
  const s = forum.settings.all
  if (!mailInReady(s)) return undefined
  const text = `${userId}-${topicId}-${today()}`
  const at = s.inAddress.lastIndexOf('@')
  return `${s.inAddress.slice(0, at)}+${text}-${keyOf(forum, text)}${s.inAddress.slice(at)}`
}
/** Who may answer what at this address. Null for anything the forum didn't make, or made too long ago. */
export function readReplyAddress(forum: Forum, address: string): { userId: string; topicId: string } | null {
  const m = /\+((\d{1,18})-(\d{1,18})-(\d{1,6}))-([a-z2-7]{20})@/i.exec(address)
  if (!m || !sameSecret(m[5]!.toLowerCase(), keyOf(forum, m[1]!)) || Number(m[4]) < today() - DAYS) return null
  return { userId: m[2]!, topicId: m[3]! }
}

/** In every notification, so what people quote below their answer can be cut off. Mail programs keep a line like this. */
export const cutLine = () => `-- ${t('Write your reply above this line')} --`
/** Whatever language the email was in, because the member may have chosen another one since. */
const cutLines = () => everyLanguage('Write your reply above this line').map((x) => `-- ${x} --`)

/** What someone wrote, without the email they answered and their signature. */
export function ownWords(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').replaceAll('\u00a0', ' ').split('\n')
  const cuts = cutLines()
  const marker = lines.findIndex((x) => cuts.some((cut) => x.includes(cut)))
  if (marker >= 0) lines.splice(marker)
  const signature = lines.findIndex((x) => x === '-- ' || x === '--')
  if (signature >= 0) lines.splice(signature)
  const quoted = (x: string) => /^\s*>/.test(x)
  const drop = () => {
    while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  }
  drop()
  const had = marker >= 0 || (lines.length > 0 && quoted(lines.at(-1)!))
  while (lines.length && (quoted(lines.at(-1)!) || !lines.at(-1)!.trim())) lines.pop()
  // "On Monday, Ada wrote:", in any language and on one or two lines. Outlook puts a few lines such as "From: Ada" there.
  if (had && /:\s*$/.test(lines.at(-1) ?? '')) {
    const end = lines.pop()!
    if (!/\d/.test(end) && /\d/.test(lines.at(-1) ?? '')) lines.pop()
  } else if (had) {
    const head = lines.findLastIndex((x, i) => !x.trim() || i === 0)
    const block = lines.slice(head + 1).filter((x) => x.trim() && !/^\s*_{5,}\s*$/.test(x))
    if (block.length > 2 && block.every((x) => /^\s*\*?[\p{L} -]{2,20}:\*?\s/u.test(x))) lines.splice(head)
  }
  drop()
  while (lines.length && /^\s*_{5,}\s*$/.test(lines.at(-1)!)) lines.pop()
  return lines.join('\n').trim()
}

/** For mail programs that send only HTML. Everything but the words goes. No pattern here starts over at each "<", so a strange email can't keep the forum busy. */
export function plain(html: string): string {
  const small = html.replace(/[A-Z]+/g, (x) => x.toLowerCase())
  let kept = ''
  let at = 0
  for (const m of small.matchAll(/<(style|script|head|blockquote)(?=[\s>])/g)) {
    if (m.index < at) continue
    const close = `</${m[1]}>`
    // A quote can hold others, so all of it goes.
    const end = m[1] === 'blockquote' ? small.lastIndexOf(close) : small.indexOf(close, m.index)
    if (end < m.index) break
    kept += `${html.slice(at, m.index)}${m[1] === 'blockquote' ? '\n' : ''}`
    at = end + close.length
  }
  return (kept + html.slice(at)).replace(/<(br|\/p|\/div|\/li|\/h\d)\b[^<>]*>/gi, '\n').replace(/<[^<>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, '’').replace(/&amp;/g, '&')
}

/** Sent by a program, such as an out-of-office note or a message that came back. Answering those goes on forever. */
const automatic = ({ headers }: Email) => headers.some(({ key, value }) =>
  (key === 'auto-submitted' && value.trim().toLowerCase() !== 'no') || (key === 'precedence' && /bulk|junk|list|auto_reply/i.test(value))
  || ['x-autoreply', 'x-autorespond', 'list-id'].includes(key) || (key === 'return-path' && value.trim() === '<>') || (key === 'content-type' && /multipart\/report/i.test(value)))

export class MailIn {
  #often = createLimiter(10, 60_000)
  constructor(private forum: Forum) {}

  /** The "mail-in" job, every minute. */
  async check() {
    const { inHost: host, inPort: port, inUser: user, inPassword: password } = this.forum.settings.all
    return readMailbox({ host, port, user, password }, (raw) => this.receive(raw))
  }

  async receive(raw: Buffer) {
    const { sql } = this.forum
    const email = await PostalMime.parse(raw, { maxNestingDepth: 20 }).catch(() => null)
    if (!email || automatic(email)) return
    const addresses = [...(email.to ?? []), ...(email.cc ?? [])].map((x) => x.address ?? '')
    for (const { key, value } of email.headers) if (['delivered-to', 'x-original-to', 'envelope-to'].includes(key)) addresses.push(value)
    const about = addresses.map((x) => readReplyAddress(this.forum, x)).find(Boolean)
    const member = about && (await findAccount(sql, { id: about.userId }))
    // Anything else in the mailbox gets no answer, so nobody can make the forum send email.
    if (!about || !member?.confirmed || member.email.toLowerCase() !== email.from?.address?.toLowerCase()) return
    const id = createHash('sha256').update(email.messageId ? `${member.id} ${email.messageId}` : raw).digest()
    if (!(await sql`INSERT INTO mail_received (id) VALUES (${id}) ON CONFLICT DO NOTHING`).count) return
    await inLanguage(member.language, () => this.#take(about, email, member))
  }

  async #take(about: { userId: string; topicId: string }, email: Email, member: Account) {
    const problem = await this.#post(about, email).catch((err) => {
      this.forum.report('mail-in', err)
      return t('Something went wrong. Try again in a moment.')
    })
    if (!problem || !this.#often.take(`no ${member.id}`)) return
    const { name } = this.forum.settings.all
    await this.forum.mail({ to: member.email, subject: `[${name}] ${t('Your reply wasn’t posted')}`, text: `${problem}\n\n${t('You can also write it on the forum: {url}', { url: `${this.forum.config.origin}/t/${about.topicId}` })}` })
  }

  /** Posts the reply, by the same rules as on the page. Returns why it can't. */
  async #post({ userId, topicId }: { userId: string; topicId: string }, email: Email): Promise<string | undefined> {
    const { forum } = this
    const who = await forum.whoIs(userId)
    const found = who && (await visibleTopic(forum, { var: { who } }, topicId))
    if (!found) return t('The topic is gone, or you can’t see it any more.')
    const { topic, section, reader } = found
    if (!who.can('reply.create', section.id)) return t('You can’t write in this topic.')
    if (!mayReply(topic, reader)) return t('This topic is locked, so it takes no more replies.')
    const body = ownWords(email.text?.trim() ? email.text : plain(email.html ?? ''))
    if (!body) return t('There was no text above the line in your email.')
    const { problem, hold } = await checkWritten(forum, this.#often, { id: userId, can: who.can }, { sectionId: section.id, title: null, body, postId: null })
    if (problem) return problem
    const post = await forum.createReply({ topicId, authorId: userId, body, hold })
    return post ? undefined : t('The topic is gone, or you can’t see it any more.')
  }
}
