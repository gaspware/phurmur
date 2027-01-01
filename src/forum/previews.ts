import { decodeHTML } from 'entities'
import { html } from 'hono/html'
import { fetchPublic, type Fetched } from '../core/fetch-public.ts'
import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import { loneLinks } from '../core/markdown.ts'
import { MAX_IMAGE } from '../core/uploads.ts'

type Preview = { url: string; title: string; description: string; site: string; image: string | null }
const PER_POST = 5
const MAX_PAGE = 512 * 1024

/** The player for a video, from the address of its page. The pages in frameHosts are all a post can show. */
export const frameHosts = ['https://www.youtube-nocookie.com', 'https://player.vimeo.com']
export function playerOf(address: string): { site: string; player: string; about: string } | null {
  if (!URL.canParse(address)) return null
  const url = new URL(address)
  const host = url.hostname.replace(/^(www|m)\./, '')
  const asked = `url=${encodeURIComponent(address)}`
  const youtube = host === 'youtu.be' ? url.pathname.slice(1) : host === 'youtube.com'
    ? (url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1]) : null
  if (youtube && /^[\w-]{11}$/.test(youtube)) {
    const start = /^(\d{1,6})s?$/.exec(url.searchParams.get('t') ?? url.searchParams.get('start') ?? '')?.[1]
    return { site: 'YouTube', player: `${frameHosts[0]}/embed/${youtube}?autoplay=1${start ? `&start=${start}` : ''}`, about: `https://www.youtube.com/oembed?format=json&${asked}` }
  }
  const vimeo = host === 'vimeo.com' && /^\/(\d{5,12})(?:\/([0-9a-f]+))?\/?$/.exec(url.pathname)
  if (vimeo) return { site: 'Vimeo', player: `${frameHosts[1]}/video/${vimeo[1]}?autoplay=1&dnt=1${vimeo[2] ? `&h=${vimeo[2]}` : ''}`, about: `https://vimeo.com/api/oembed.json?${asked}` }
  return null
}

const tidy = (text: unknown, length: number) => {
  const words = typeof text === 'string' ? decodeHTML(text).replace(/[\s\p{C}]+/gu, ' ').trim() : ''
  return words.length > length ? `${words.slice(0, length - 1).trimEnd()}…` : words
}

/**
 * The meta tags and the title of a page. It reads each character once, because whoever made the page may want this to take forever:
 * a regular expression that starts over at every "<meta" took minutes for half a megabyte of them.
 */
function readHead(page: string): { meta: Map<string, string>; title: string | undefined } {
  const meta = new Map<string, string>()
  let title: string | undefined
  // Only A to Z, because other letters can change the length, and then the places no longer fit.
  const small = page.replace(/[A-Z]+/g, (x) => x.toLowerCase())
  for (let at = page.indexOf('<'); at >= 0; at = page.indexOf('<', at)) {
    if (page.startsWith('<!--', at)) {
      at = page.indexOf('-->', at)
      if (at < 0) break
      continue
    }
    const name = /^[a-z]{1,10}/.exec(small.slice(at + 1, at + 12))?.[0]
    let end = at + 1
    for (let quote = ''; end < page.length && (quote || page[end] !== '>'); end++) {
      const x = page[end]!
      if (quote) quote = x === quote ? '' : quote
      else if (name && (x === '"' || x === "'")) quote = x
    }
    if (end >= page.length) break
    if (name === 'meta' && end - at < 5000) {
      const values: Record<string, string> = {}
      for (const m of page.slice(at + 5, end).matchAll(/[\s/]*([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?|["'=]/gy)) if (m[1]) values[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4] ?? ''
      const about = (values.property ?? values.name ?? '').toLowerCase()
      if (about && values.content && !meta.has(about)) meta.set(about, values.content)
    } else if (name === 'title') title ??= page.slice(end + 1, page.indexOf('<', end) < 0 ? undefined : page.indexOf('<', end))
    else if (name === 'script' || name === 'style') {
      end = small.indexOf(`</${name}`, end)
      if (end < 0) break
    }
    at = end
  }
  return { meta, title }
}

/** What a page says about itself, from the top of its HTML. */
export function readPage({ url, type, data }: Fetched): Omit<Preview, 'url'> | null {
  if (!/^(text\/html|application\/xhtml\+xml)/.test(type)) return null
  const named = (/charset=["']?([\w-]+)/.exec(type) ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(data.subarray(0, 2048).toString('latin1')))?.[1]
  let page: string
  try {
    page = new TextDecoder(named ?? 'utf-8').decode(data)
  } catch {
    page = data.toString('utf8')
  }
  const { meta, title: called } = readHead(page)
  const title = tidy(meta.get('og:title') ?? meta.get('twitter:title') ?? called, 200)
  if (!title) return null
  const image = decodeHTML(meta.get('og:image:secure_url') ?? meta.get('og:image') ?? meta.get('twitter:image') ?? '').trim()
  return {
    title, description: tidy(meta.get('og:description') ?? meta.get('description'), 300),
    site: tidy(meta.get('og:site_name'), 60) || new URL(url).hostname.replace(/^www\./, ''),
    image: image && URL.canParse(image, url) ? new URL(image, url).href : null,
  }
}

/**
 * Shows what is behind a link that has a line to itself. The server reads the page and keeps the picture,
 * so the other site learns nothing about who reads the topic.
 */
export class Previews {
  /** For tests, which have no internet. */
  allow: ((ip: string) => boolean) | undefined
  constructor(private forum: Forum) {}

  #wanted = (bodies: string[]) => [...new Set(bodies.flatMap((body) => loneLinks(body).slice(0, PER_POST)))]
    .filter((url) => url.length < 1000 && new URL(url).origin !== this.forum.config.origin)

  /** Looks up the links in a new text in the background. Again after a week, for what has changed. */
  async want(body: string) {
    if (!this.forum.settings.all.linkPreviews) return
    for (const url of this.#wanted([body])) {
      const due = await this.forum.sql`INSERT INTO link_previews AS p (url) VALUES (${url})
        ON CONFLICT (url) DO UPDATE SET tried_at = now() WHERE p.tried_at < now() - interval '7 days' RETURNING url`
      if (due.length) await this.forum.jobs.add(this.forum.sql, 'link-preview', { url })
    }
  }

  /** The "link-preview" job. A page that can't be read stays an ordinary link, and is no error of the forum. */
  async load({ url }: { url: string }) {
    const { sql, uploads } = this.forum
    const about = await this.#about(url).catch(() => null)
    if (!about) return
    let image: string | null = null
    if (about.image) {
      try {
        const { data } = await fetchPublic(about.image, { max: MAX_IMAGE, accept: 'image/webp,image/png,image/jpeg,image/gif', allow: this.allow })
        image = await uploads.add(null, data)
      } catch { /* Then without one. */ }
    }
    await sql`UPDATE link_previews SET found = true, title = ${about.title}, description = ${about.description}, site = ${about.site}, image = ${image} WHERE url = ${url}`
  }

  async #about(url: string): Promise<Omit<Preview, 'url'> | null> {
    const video = playerOf(url)
    if (!video) return readPage(await fetchPublic(url, { max: MAX_PAGE, cut: true, accept: 'text/html,application/xhtml+xml', allow: this.allow }))
    const { data } = await fetchPublic(video.about, { max: MAX_PAGE, accept: 'application/json', allow: this.allow })
    const { title, author_name: author, thumbnail_url: image } = JSON.parse(data.toString('utf8')) as Record<string, unknown>
    return { title: tidy(title, 200) || video.site, description: tidy(author, 100), site: video.site, image: typeof image === 'string' && URL.canParse(image) ? image : null }
  }

  /** The cards for the links in these texts, by address. */
  async cards(bodies: string[]): Promise<Map<string, string>> {
    const urls = this.forum.settings.all.linkPreviews ? this.#wanted(bodies) : []
    const rows = !urls.length ? [] : await this.forum.sql<Preview[]>`
      SELECT url, title, description, site, image FROM link_previews WHERE found AND url = ANY (${urls})`
    return new Map(rows.map((p) => [p.url, String(card(p))]))
  }
}

function card({ url, title, description, site, image }: Preview) {
  const video = playerOf(url)
  return html`<div class="link-card${video ? ' video' : ''}"${video ? html` data-player="${video.player}"` : ''}>
${image ? html`<img src="/uploads/${image}" alt="" loading="lazy">` : ''}
${video ? html`<button type="button" class="play" hidden>${t('Play')}</button>` : ''}
<div><p><a href="${url}" rel="nofollow ugc noopener">${title}</a></p>${description ? html`<p>${description}</p>` : ''}<p class="meta">${site}${video ? html` <span class="play-note" hidden>· ${t('Playing it connects you to {site}.', { site })}</span>` : ''}</p></div>
</div>
`
}
