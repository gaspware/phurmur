import { randomBytes } from 'node:crypto'
import type { Forum } from '../core/forum.ts'
import { postPublic } from '../core/fetch-public.ts'
import { listPosts, pageOf, postPath, lastShown, topicPath, type Section, type Topic } from './queries.ts'
import { withoutSpoilers } from '../core/spoiler.ts'
import { t } from '../core/i18n.ts'
import { tagsOf } from './tags.ts'

/** What AI services may do: answer with what the forum says and learn from it, only answer with it, or neither. */
export const aiChoices = ['all', 'answers', 'none'] as const
export type AiChoice = (typeof aiChoices)[number]

// The names AI services look for in robots.txt, from their own documentation. Google, Bing, Apple and DuckDuckGo use their
// ordinary crawlers for AI answers too, so those can't be refused without leaving the search engine.
const learning = [
  'GPTBot', 'ClaudeBot', 'anthropic-ai', 'Google-Extended', 'Applebot-Extended', 'CCBot', 'Meta-ExternalAgent', 'Amazonbot', 'Bytespider',
  'MistralAI-Training', 'cohere-training-data-crawler',
]
const answering = [
  'OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User', 'Meta-WebIndexer', 'Meta-ExternalFetcher',
  'Amzn-SearchBot', 'Amzn-User', 'MistralAI-Index', 'MistralAI-User', 'DuckAssistBot', 'ExaSearchBot',
]
/** Pages that are about the person looking, or that only repeat what is elsewhere. */
const closed = [
  '/admin', '/account', '/drafts', '/following', '/forgot', '/join', '/messages', '/moderation', '/new', '/notifications', '/posts/', '/s/*/new', '/saved', '/search',
  '/sign-in', '/sign-up', '/unread', '/unsubscribe', '/*?*quote=',
]

export function robotsText(forum: Forum): string {
  const { ai, searchable } = forum.settings.all
  const refused = [...(ai === 'all' && searchable ? [] : learning), ...(ai === 'none' || !searchable ? answering : [])]
  // When search engines may not show the forum, they must still be able to read that in the answers.
  return [
    ...(refused.length ? [...refused.map((name) => `User-agent: ${name}`), 'Disallow: /', ''] : []),
    'User-agent: *', ...closed.map((x) => `Disallow: ${x}`), '',
    ...(searchable ? [`Sitemap: ${forum.config.origin}/sitemap.xml`, ''] : []),
  ].join('\n')
}

/** The sections visitors see, also when a member asks. */
export const openSections = ({ permissions }: Forum) => {
  const guests = permissions.groupsOf(null)
  return permissions.sections.filter((id) => permissions.can(guests, 'section.view', id))
}
/** Whether there are texts for programs, such as /llms.txt. */
export const readByAi = ({ settings: { all } }: Forum) => all.searchable && all.ai !== 'none'

/** One line, where nothing can start a link or another line. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').replace(/[[\]\\]/g, '\\$&').trim()

/** A page of a topic as Markdown, with what visitors see. Null when that page doesn't exist. */
export async function topicText(forum: Forum, topic: Topic, section: Section, page: number): Promise<string | null> {
  const { sql, config: { origin } } = forum
  const pages = pageOf(await lastShown(sql, topic.id))
  if (page > pages) return null
  const [posts, tags] = await Promise.all([listPosts(sql, topic.id, page, { id: null, moderator: false }), tagsOf(sql, [topic.id])])
  const path = topicPath(topic)
  const named = tags.get(topic.id) ?? []
  return [
    `# ${oneLine(topic.title)}`, '',
    `- ${t('Address')}: ${origin}${path}`, `- ${t('Section')}: ${oneLine(section.name)}`,
    ...(named.length ? [`- ${t('Tags')}: ${named.map((x) => oneLine(x.name)).join(', ')}`] : []),
    ...(pages > 1 ? [`- ${t('Page {n} of {pages}', { n: page, pages })}`] : []), '',
    ...posts.flatMap((p) => [
      `## ${oneLine(p.author ?? t('Deleted member'))}, ${p.createdAt.toISOString().slice(0, 10)}`, '', `${origin}${postPath(topic, p.number)}`, '',
      // Links and pictures inside the forum, which would lead nowhere from another place.
      withoutSpoilers(p.body, `(${t('Hidden text')})`).replaceAll('](/', `](${origin}/`).trim(), '',
    ]),
    ...(page < pages ? [`[${t('Next')}](${origin}${path}.md?page=${page + 1})`, ''] : []),
  ].join('\n')
}

/** IndexNow passes what is sent to it on to Bing, Yandex, Naver, Seznam and others that take part. */
const ADDRESS = 'https://api.indexnow.org/indexnow'
const MOST = 5000
export const newKey = () => randomBytes(16).toString('hex')

/** Tells search engines which topics are new or changed. Kept in memory: they find what is lost in a restart through the sitemap. */
export class Engines {
  #changed = new Map<string, string>()
  constructor(private forum: Forum) {}

  /** Replaced in tests. */
  send = (body: object) => postPublic(ADDRESS, { headers: { 'content-type': 'application/json; charset=utf-8' }, body: Buffer.from(JSON.stringify(body)) })

  get on() {
    const { indexNow, indexNowKey, searchable } = this.forum.settings.all
    return indexNow && !!indexNowKey && searchable
  }

  changed(topic: Topic) {
    if (this.on && this.#changed.size < MOST && openSections(this.forum).includes(topic.sectionId)) this.#changed.set(topic.id, topicPath(topic))
  }

  async tell() {
    const list = [...this.#changed]
    this.#changed.clear()
    if (!list.length || !this.on) return
    const { origin } = this.forum.config
    const key = this.forum.settings.all.indexNowKey
    const status = await this.send({ host: new URL(origin).host, key, keyLocation: `${origin}/${key}.txt`, urlList: list.map(([, path]) => origin + path) })
    if (status === 200 || status === 202) return
    // Tried again next time, unless it is the forum they don't accept.
    if (status === 429 || status >= 500) for (const [id, path] of list) if (!this.#changed.has(id)) this.#changed.set(id, path)
    throw new Error(`IndexNow answered ${status}`)
  }
}
