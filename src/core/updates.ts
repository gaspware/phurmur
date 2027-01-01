import { compareVersions } from '../marketplace/listing.ts'
import { readFile, version } from '../web/version.ts'
import type { Forum } from './forum.ts'
import { t } from './i18n.ts'

export type Release = { version: string; url: string; notes: string }

/** The newest release on GitHub, from the repository in package.json. A fork changes it there. */
export function releaseAddress(repository: unknown = (JSON.parse(readFile('package.json')) as { repository?: string }).repository): string | null {
  const name = typeof repository === 'string' ? /^github:([\w-]+\/[\w.-]+)$/.exec(repository)?.[1] : undefined
  return name ? `https://api.github.com/repos/${name}/releases/latest` : null
}

/** Looks for a new version once a day and tells the admins. Installing it happens outside Phurmur, where the container runs. */
export class Updates {
  address = releaseAddress()
  constructor(private forum: Forum) {}

  /** The newest version, when it is newer than this one. */
  get available(): Release | null {
    const { newVersion } = this.forum.settings.all
    return newVersion && compareVersions(newVersion.version, version) > 0 ? newVersion : null
  }

  async check(): Promise<void> {
    const { forum, address } = this
    if (!address) return
    const res = await fetch(address, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) }).catch(() => null)
    // 404 is the answer while nothing has been released.
    if (res?.status === 404) return
    const release = res?.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null
    const found = typeof release?.tag_name === 'string' ? /^v?(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1] : undefined
    const url = String(release?.html_url)
    if (!found || !url.startsWith('https://')) throw new Error(t('The list of versions doesn’t answer. Try again later.'))
    const before = forum.settings.all.newVersion?.version
    await forum.settings.save(forum.sql, { newVersion: { version: found, url, notes: typeof release!.body === 'string' ? release!.body.slice(0, 20_000) : '' } })
    if (found !== before && this.available) await forum.tellAdmins(t('Phurmur {version} is out', { version: found }), '/admin/system')
  }
}
