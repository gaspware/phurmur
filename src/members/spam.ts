import { createHash } from 'node:crypto'
import type { Forum } from '../core/forum.ts'
import { fetchPublic, isPublic } from '../core/fetch-public.ts'
import { t } from '../core/i18n.ts'
import type { Db } from '../db/client.ts'

/** A question people answer when they sign up. Any of the answers is right. */
export type Question = { question: string; answers: string[] }

/** Reads one "Question | answer | another answer" per line. Returns the first bad line as an error. */
export function parseQuestions(text: string): { questions: Question[] } | { error: string } {
  const questions: Question[] = []
  for (const line of text.split('\n').map((x) => x.trim()).filter(Boolean)) {
    const [question, ...answers] = line.split('|').map((x) => x.trim())
    if (!question || !answers.length || !answers.every(plain)) return { error: line }
    questions.push({ question, answers })
  }
  return { questions }
}
export const formatQuestions = (list: Question[]) => list.map((x) => [x.question, ...x.answers].join(' | ')).join('\n')
/** Small letters, and only letters and numbers, so spelling it a little differently is fine. */
const plain = (text: string) => text.slice(0, 200).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
export const isAnswer = ({ answers }: Question, text: string) => answers.some((x) => plain(x) === plain(text))

/** An address may have something after a plus, which reaches the same person. */
const mailbox = (email: string) => email.toLowerCase().replace(/\+.*(?=@[^@]*$)/, '')
const hashOf = (email: string) => createHash('sha256').update(mailbox(email)).digest()
export const blockEmail = (db: Db, email: string) => db`INSERT INTO blocked_emails (hash) VALUES (${hashOf(email)}) ON CONFLICT DO NOTHING`

/** How sure the list must be about a network address, in percent. Many people can share one. */
const SURE = 75
type Found = { appears?: number; confidence?: number }

/** Keeps known spammers from signing up. */
export class Spam {
  constructor(private forum: Forum) {}

  /** Asks stopforumspam.org. Replaced in tests. */
  ask = async (query: Record<string, string>): Promise<Record<string, unknown>> => JSON.parse((await fetchPublic(
    `https://api.stopforumspam.org/api?json&${new URLSearchParams(query)}`, { max: 20_000, accept: 'application/json', signal: AbortSignal.timeout(5000) })).data.toString())

  async #isKnown(email: string, ip: string): Promise<boolean> {
    try {
      // The address itself stays here. The list knows it by its hash.
      const answer = await this.ask({ emailhash: createHash('md5').update(email.toLowerCase()).digest('hex'), ...(isPublic(ip) ? { ip } : {}) })
      return Object.entries(answer).some(([key, value]) => {
        const { appears, confidence } = (value && typeof value === 'object' ? value : {}) as Found
        return !!appears && (/^email/i.test(key) || (key === 'ip' && Number(confidence) >= SURE))
      })
    } catch (err) {
      // People can still join when the list doesn't answer.
      this.forum.report('list of spammers', err)
      return false
    }
  }

  /** Why someone can't have an account with this address, or undefined when they can. */
  async refuses(email: string, ip: string | null): Promise<string | undefined> {
    const { sql, settings } = this.forum
    const { blockedDomains, checkSpammers } = settings.all
    const domain = email.split('@').at(-1)!.toLowerCase()
    const why = blockedDomains.some((x) => domain === x || domain.endsWith(`.${x}`)) ? 'its domain is blocked'
      : (await sql`SELECT 1 FROM blocked_emails WHERE hash = ${hashOf(email)}`).length ? 'it belonged to a spammer'
      : checkSpammers && ip && (await this.#isKnown(email, ip)) ? 'it is on the list of spammers' : null
    if (!why) return undefined
    void this.forum.log('sign-up', `An address at ${domain} was refused, because ${why}.`)
    return t('This email address can’t be used here. Try another one, or ask those who run the forum.')
  }
}
