import type { Db } from '../db/client.ts'
import { setMainLanguage } from './i18n.ts'
import type { Question } from '../members/spam.ts'
import type { Release } from './updates.ts'
import type { Vault } from './crypto.ts'
import type { AiChoice } from '../forum/engines.ts'

export type Link = { label: string; url: string }
export type Settings = {
  name: string
  /** For visitors, and members who didn't choose one. */
  language: string
  /** An uploaded image, by file name. */
  logo: string
  /** The id of the theme in use. */
  theme: string
  headerLinks: Link[]
  footerLinks: Link[]
  /** What is at /. Empty for the blocks of the front page, page:<id> for a page of the admin's own, or <extension>:<id>. */
  frontPage: string
  /** Whether people can sign up here with an email address. */
  signUp: boolean
  smtpHost: string
  smtpPort: number
  smtpUser: string
  smtpPassword: string
  mailFrom: string
  /** A mailbox read over POP3, so people can answer notifications by email. inAddress is what reaches it, also with +something before the @. */
  inHost: string
  inPort: number
  inUser: string
  inPassword: string
  inAddress: string
  /** The key pair for notifications in browsers, as JSON. Empty until someone turns them on. */
  pushKeys: string
  /** An uploaded square image for tabs, home screens and notifications. */
  icon: string
  /** An outside account service that speaks OpenID Connect. Off while the issuer is empty. */
  oidcIssuer: string
  oidcClientId: string
  oidcClientSecret: string
  oidcLabel: string
  /** How many posts of a new member a moderator must approve. 0 turns it off. */
  approveFirst: number
  /** A newcomer's post with more links than this waits for a moderator. */
  newcomerLinks: number
  newcomerPerHour: number
  /** Posts with one of these wait for a moderator. */
  heldWords: string[]
  /** One of these is asked when someone signs up with an email address. */
  signUpQuestions: Question[]
  /** Addresses at these, and at what is below them, can't sign up. */
  blockedDomains: string[]
  /** Asks stopforumspam.org about everyone who signs up. */
  checkSpammers: boolean
  /** Members can change their own username. */
  renames: boolean
  /** Makes a backup every day, and keeps the newest three. */
  dailyBackup: boolean
  /** Looks for new versions of Phurmur every day. */
  checkVersion: boolean
  newVersion: Release | null
  /** When the marketplace was last asked for updates. Empty is never. */
  lastLooked: string
  /** The version that ran last, for the name of the backup before an upgrade. */
  lastVersion: string
  /** False until the admin has been through the setup guide. */
  guideDone: boolean
  /** The address extensions and themes are installed from. Empty turns it off. */
  marketplace: string
  /** Shows what the page behind a link is about, and plays videos in posts. */
  linkPreviews: boolean
  /** The endings of files members may attach, and how large one may be. */
  fileTypes: string[]
  fileMb: number
  /** Members who moderate or run the forum must have a second step when they sign in with a password. */
  staffTwoStep: boolean
  /** What the forum is about, for search engines and shared links. */
  description: string
  /** An uploaded image for links to pages that have none of their own. */
  shareImage: string
  /** False asks search engines to leave the forum out. */
  searchable: boolean
  ai: AiChoice
  /** Tells search engines about new topics through indexnow.org. The key is public: a file with it shows that the forum is ours. */
  indexNow: boolean
  indexNowKey: string
  /** Codes that show Google and Bing who runs the forum. */
  verifyGoogle: string
  verifyBing: string
  /** Turns off passwords here, so the outside service is the only way in. */
  oidcOnly: boolean
}

const defaults: Settings = {
  name: 'Phurmur', language: 'en', logo: '', theme: 'starter', frontPage: '', headerLinks: [], footerLinks: [],
  signUp: false, approveFirst: 1, newcomerLinks: 1, newcomerPerHour: 5, heldWords: [],
  signUpQuestions: [], blockedDomains: [], checkSpammers: false, renames: true,
  smtpHost: '', smtpPort: 587, smtpUser: '', smtpPassword: '', mailFrom: '',
  inHost: '', inPort: 995, inUser: '', inPassword: '', inAddress: '', pushKeys: '', icon: '',
  oidcIssuer: '', oidcClientId: '', oidcClientSecret: '', oidcLabel: '', oidcOnly: false, staffTwoStep: false,
  dailyBackup: true, checkVersion: true, newVersion: null, lastLooked: '', lastVersion: '', guideDone: true,
  linkPreviews: true, fileMb: 10,
  fileTypes: ['pdf', 'txt', 'log', 'md', 'csv', 'json', 'xml', 'yml', 'yaml', 'diff', 'patch', 'zip', 'gz', '7z', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'mp3', 'ogg', 'mp4', 'webm'],
  description: '', shareImage: '', searchable: true, ai: 'all', indexNow: false, indexNowKey: '', verifyGoogle: '', verifyBing: '',
  marketplace: 'https://marketplace.gaspware.dev',
}
const secret: (keyof Settings)[] = ['smtpPassword', 'oidcClientSecret', 'inPassword', 'pushKeys']

/** Kept in memory and written through, so a page doesn't cost a query for its settings. */
export class SettingsStore {
  #values = defaults
  constructor(private vault: Vault) {}

  get all(): Readonly<Settings> {
    return this.#values
  }

  async load(db: Db) {
    const rows = await db<{ key: string; value: unknown }[]>`SELECT key, value FROM settings`
    const known = rows.filter((r) => r.key in defaults)
    this.#values = {
      ...defaults,
      ...Object.fromEntries(known.map((r) => [
        r.key, (secret as string[]).includes(r.key) ? this.vault.open(String(r.value)) : r.value,
      ])),
    }
    setMainLanguage(this.#values.language)
  }

  async save(db: Db, changes: Partial<Settings>) {
    for (const [key, value] of Object.entries(changes)) {
      const stored = (secret as string[]).includes(key) ? this.vault.seal(String(value)) : value
      await db`INSERT INTO settings (key, value) VALUES (${key}, ${db.json(stored)})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`
    }
    this.#values = { ...this.#values, ...changes }
    if (changes.language) setMainLanguage(changes.language)
  }
}

/** Reads one "Label | address" per line. Returns the first bad line as an error. */
export function parseLinks(text: string): { links: Link[] } | { error: string } {
  const links: Link[] = []
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.lastIndexOf('|')
    const label = line.slice(0, Math.max(at, 0)).trim()
    const url = line.slice(at + 1).trim()
    const local = /^\/(?![/\\])/.test(url)
    const web = URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)
    if (!label || !(local || web)) return { error: line }
    links.push({ label, url })
  }
  return { links }
}
export const formatLinks = (links: Link[]) => links.map((l) => `${l.label} | ${l.url}`).join('\n')
