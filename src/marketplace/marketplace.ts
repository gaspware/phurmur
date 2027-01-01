import { createHash } from 'node:crypto'
import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import { API_VERSION } from '../extensions/api.ts'
import { THEME_FORMAT } from '../themes/manifest.ts'
import { compareVersions, isHash, readDetail, readListing, type Item, type Release } from './listing.ts'

export type Kind = 'extension' | 'theme'
/** What an install from a marketplace has to turn out to be. */
export type Origin = { source: string; id: string; version: string }
/** What is known about a package that came from a marketplace. */
export type FromMarketplace = { source: string | null; latest: string | null; withdrawn: string | null }

const MAX_LISTING = 5 * 1024 * 1024
const MAX_PACKAGE = 20 * 1024 * 1024
const typeOf = (kind: Kind) => `phurmur-${kind}`
const supported: Record<Kind, number> = { extension: API_VERSION, theme: THEME_FORMAT }

class NotThere extends Error {}

/** The address without what doesn't matter, or null when it can't be one. Empty turns the marketplace off. */
export function readAddress(text: string): string | null {
  if (!text) return ''
  const url = URL.canParse(text) ? new URL(text) : null
  // Without https anyone on the way could change both the package and its checksum.
  const safe = url?.protocol === 'https:' || (url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  return url && safe && !url.username && !url.password && !url.search && !url.hash ? url.href.replace(/\/+$/, '') : null
}

/** Finds, installs and updates extensions and themes from the marketplace in the settings. docs/MARKETPLACE.md says what it must answer. */
export class Marketplace {
  constructor(private forum: Forum) {}

  get address() {
    return this.forum.settings.all.marketplace
  }

  async #get(url: string, max: number): Promise<Uint8Array> {
    let res: Response
    try {
      // A redirect could lead to another host than the one the admin chose.
      res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
    } catch {
      throw new Error(t('The marketplace doesn’t answer. Try again later.'))
    }
    if (res.status === 404) {
      await res.body?.cancel()
      throw new NotThere(t('The marketplace doesn’t have this.'))
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel()
      throw new Error(t('The marketplace answered with an error ({status}). Try again later.', { status: res.status }))
    }
    const parts: Uint8Array[] = []
    let size = 0
    try {
      for await (const part of res.body) {
        if ((size += part.length) > max) throw new RangeError()
        parts.push(part)
      }
    } catch (err) {
      throw new Error(err instanceof RangeError ? t('What the marketplace sent is too large.') : t('The marketplace doesn’t answer. Try again later.'))
    }
    return Buffer.concat(parts)
  }
  async #json(path: string, address = this.address): Promise<unknown> {
    const data = await this.#get(`${address}/api/v1/${path}`, MAX_LISTING)
    try {
      return JSON.parse(new TextDecoder().decode(data))
    } catch {
      throw new Error(t('That address doesn’t answer like a marketplace.'))
    }
  }

  async browse(kind: Kind, words = '', address = this.address): Promise<{ items: Item[]; total: number }> {
    const query = new URLSearchParams({ type: typeOf(kind), limit: '100', ...(words && { q: words }) })
    const listing = readListing(await this.#json(`extensions?${query}`, address), typeOf(kind))
    if (!listing) throw new Error(t('That address doesn’t answer like a marketplace.'))
    return listing
  }

  async #detail(kind: Kind, id: string) {
    const detail = readDetail(await this.#json(`extensions/${id}`), typeOf(kind))
    if (detail?.id !== id) throw new NotThere(t('The marketplace doesn’t have this.'))
    return detail
  }
  /** The newest version this Phurmur can run. */
  #newest = (kind: Kind, releases: Release[]) => releases
    .filter((r) => !r.withdrawn && !r.version.includes('-') && r.api <= supported[kind])
    .sort((a, b) => compareVersions(b.version, a.version))[0]

  /** Installs or updates a package, after checking that it is the one the marketplace approved. */
  async install(kind: Kind, id: string): Promise<void> {
    const source = this.address
    if (!source) throw new Error(t('The marketplace is turned off.'))
    const release = this.#newest(kind, (await this.#detail(kind, id)).releases)
    if (!release) throw new Error(t('No version of this works with this Phurmur. Upgrade Phurmur first.'))
    if (!isHash(release.sha256)) throw new Error(t('The marketplace gave no checksum, so nothing was installed.'))
    if (!URL.canParse(release.url) || new URL(release.url).origin !== new URL(source).origin) {
      throw new Error(t('The file is on another server than the marketplace, so nothing was installed.'))
    }
    const zip = await this.#get(release.url, MAX_PACKAGE)
    if (createHash('sha256').update(zip).digest('hex') !== release.sha256) {
      throw new Error(t('The file isn’t the one the marketplace approved, because its checksum is different. Nothing was installed.'))
    }
    const from = { source, id, version: release.version }
    await (kind === 'extension' ? this.forum.ext.install(zip, from) : this.forum.themes.install(zip, from))
  }

  /** Looks for new and withdrawn versions of what came from this marketplace, and tells the admins once about each. */
  async check(): Promise<void> {
    const { forum, address } = this
    const { sql } = forum
    if (!address) return
    const installed = [
      ...(await forum.ext.list()).map((x) => ({ ...x, kind: 'extension' as const, id: x.manifest.id, name: x.manifest.name, version: x.manifest.version })),
      ...(await forum.themes.list()).map((x) => ({ ...x, kind: 'theme' as const, id: x.theme.id, name: x.theme.name, version: x.theme.version })),
    ].filter((x) => x.source === address)
    let failed: unknown
    for (const x of installed) {
      let latest: string | null = null
      let withdrawn: string | null = null
      try {
        const { releases } = await this.#detail(x.kind, x.id)
        const newest = this.#newest(x.kind, releases)
        if (newest && compareVersions(newest.version, x.version) > 0) latest = newest.version
        withdrawn = releases.find((r) => r.version === x.version)?.withdrawn ?? null
      } catch (err) {
        if (!(err instanceof NotThere)) {
          failed = err
          continue
        }
        withdrawn = t('It is no longer in the marketplace.')
      }
      // Only if it is still the version that was looked up.
      const table = x.kind === 'extension' ? 'extensions' : 'themes'
      await sql`UPDATE ${sql(table)} SET latest = ${latest}, withdrawn = ${withdrawn} WHERE id = ${x.id} AND source = ${address}`
      const path = x.kind === 'extension' ? '/admin/extensions' : '/admin/themes'
      if (withdrawn && withdrawn !== x.withdrawn) await this.#tellAdmins(t('{name} {version} should no longer be used: {reason}', { name: x.name, version: x.version, reason: withdrawn }), path)
      else if (latest && latest !== x.latest) await this.#tellAdmins(t('{name} {version} is ready to install', { name: x.name, version: latest }), path)
    }
    if (failed) throw failed
  }

  #tellAdmins = (text: string, path: string) => this.forum.sql`
    INSERT INTO notifications (user_id, kind, text, path)
    SELECT ug.user_id, 'extension', ${text.slice(0, 300)}, ${path} FROM user_groups ug JOIN groups g ON g.id = ug.group_id WHERE g.system = 'admins'`
}
