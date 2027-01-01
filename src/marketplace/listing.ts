import { t } from '../core/i18n.ts'

/** A package in the list. */
export type Item = {
  id: string; name: string; description: string; author: string; license: string; homepage: string
  version: string; verified: boolean
}
export type Release = {
  version: string; url: string; sha256: string
  /** The extension API or theme format it needs. */
  api: number
  /** Why it should no longer be used. */
  withdrawn: string | null
}

const isVersion = (v: unknown): v is string => typeof v === 'string' && v.length < 60 && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v)
export const isHash = (v: string) => /^[0-9a-f]{64}$/.test(v)
export const isId = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(v)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const line = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

// What a marketplace sends comes from outside, so only what looks right is used.

const readItem = (v: unknown, type: string): Item | null => (isObject(v) && v.type === type && isId(v.id) && isVersion(v.latest_version) ? {
  id: v.id, name: line(v.name, 60) || v.id, description: line(v.description, 300), author: line(v.author, 60), license: line(v.license, 40),
  homepage: typeof v.homepage === 'string' && URL.canParse(v.homepage) && new URL(v.homepage).protocol === 'https:' ? v.homepage : '',
  version: v.latest_version, verified: v.verified === true,
} : null)

export function readListing(v: unknown, type: string): { items: Item[]; total: number } | null {
  if (!isObject(v) || !Array.isArray(v.extensions)) return null
  const items = v.extensions.map((x) => readItem(x, type)).filter((x) => x !== null)
  return { items, total: typeof v.total === 'number' ? v.total : items.length }
}

export function readDetail(v: unknown, type: string): { id: string; releases: Release[] } | null {
  if (!isObject(v) || v.type !== type || !isId(v.id) || !Array.isArray(v.releases)) return null
  return {
    id: v.id,
    releases: v.releases.flatMap((r): Release[] => (isObject(r) && isVersion(r.version) ? [{
      version: r.version, url: String(r.download_url), sha256: String(r.sha256).toLowerCase(), api: Number(r.min_api) || 1,
      withdrawn: r.yanked === true ? line(r.yank_reason, 200) || t('It was withdrawn from the marketplace.') : null,
    }] : [])),
  }
}

/** Below 0 when a is older than b. A version with a suffix, such as 1.0.0-beta.1, comes before the one without. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const at = v.indexOf('-')
    return { numbers: (at < 0 ? v : v.slice(0, at)).split('.').map(Number), suffix: at < 0 ? '' : v.slice(at + 1) }
  }
  const [x, y] = [split(a), split(b)]
  for (let i = 0; i < 3; i++) if (x.numbers[i] !== y.numbers[i]) return x.numbers[i]! - y.numbers[i]!
  if (!x.suffix || !y.suffix) return Number(!x.suffix) - Number(!y.suffix)
  return x.suffix.localeCompare(y.suffix, 'en', { numeric: true })
}

/** A package with the right checksum can still hold another id or version than the list says. */
export function mustBe(found: { id: string; version: string }, wanted?: { id: string; version: string }) {
  if (wanted && (found.id !== wanted.id || found.version !== wanted.version)) {
    throw new Error(t('The marketplace lists {a}, but the file holds {b}. Nothing was installed.', { a: `${wanted.id} ${wanted.version}`, b: `${found.id} ${found.version}` }))
  }
}
