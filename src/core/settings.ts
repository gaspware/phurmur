import type { Db } from '../db/client.ts'
import type { Vault } from './crypto.ts'

export type Link = { label: string; url: string }
export type Settings = {
  name: string
  accent: string
  headerLinks: Link[]
  footerLinks: Link[]
  /** Whether people can sign up here with an email address. */
  signUp: boolean
  smtpHost: string
  smtpPort: number
  smtpUser: string
  smtpPassword: string
  mailFrom: string
  /** An outside account service that speaks OpenID Connect. Off while the issuer is empty. */
  oidcIssuer: string
  oidcClientId: string
  oidcClientSecret: string
  oidcLabel: string
  /** Turns off passwords here, so the outside service is the only way in. */
  oidcOnly: boolean
}

const defaults: Settings = {
  name: 'Phurmur', accent: '#a3324a', headerLinks: [], footerLinks: [],
  signUp: false,
  smtpHost: '', smtpPort: 587, smtpUser: '', smtpPassword: '', mailFrom: '',
  oidcIssuer: '', oidcClientId: '', oidcClientSecret: '', oidcLabel: '', oidcOnly: false,
}
const secret: (keyof Settings)[] = ['smtpPassword', 'oidcClientSecret']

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
  }

  async save(db: Db, changes: Partial<Settings>) {
    for (const [key, value] of Object.entries(changes)) {
      const stored = (secret as string[]).includes(key) ? this.vault.seal(String(value)) : value
      await db`INSERT INTO settings (key, value) VALUES (${key}, ${db.json(stored)})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`
    }
    this.#values = { ...this.#values, ...changes }
  }
}

export const isColour = (value: string) => /^#[0-9a-f]{6}$/i.test(value)

/** Black or white, whichever is easier to read on the given #rrggbb colour. */
export function textOn(colour: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(colour.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff'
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
