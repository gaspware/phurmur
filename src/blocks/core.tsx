import type { Context } from 'hono'
import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Forum } from '../core/forum.ts'
import { parseLinks } from '../core/settings.ts'
import { t, tn } from '../core/i18n.ts'
import { renderMarkdown } from '../core/markdown.ts'
import type { BlockContext } from '../extensions/api.ts'
import { forumPath } from '../forum/front.tsx'
import * as q from '../forum/queries.ts'
import { listTags } from '../forum/tags.ts'
import { sectionList, Tags, topicList, type SectionStyle, type TopicStyle } from '../forum/parts.tsx'
import { memberCounts, newMembers, onlineMembers } from '../members/queries.ts'
import type { Env } from '../web/context.tsx'
import { Author, Avatar, Time } from '../web/parts.tsx'
import type { BlockField, BlockInfo, Variant } from './types.ts'

export type CoreBlock = BlockInfo & {
  category: string
  render: (data: Record<string, any>, context: Omit<BlockContext, 'slots'> & { slots: Record<string, Child[]>; c: Context<Env>; variants: Record<string, string> }) => Child | Promise<Child>
}

/** The blocks that come with Phurmur. Their names are part of the theme format. */
export function coreBlocks(forum: Forum): CoreBlock[] {
  const { sql } = forum
  const community = t('Community')
  const content = t('Content')
  const layout = t('Layout')
  const site = t('Forum')

  const text = (name: string, label: string, more: Partial<BlockField> = {}): BlockField => ({ name, label, type: 'text', ...more })
  const title = (value: string) => text('title', t('Title'), { default: value })
  const limit = (value: number) => text('limit', t('How many'), { type: 'number', default: value, min: 1, max: 30 })
  const pick = (name: string, label: string, options: Record<string, string>): Variant =>
    ({ name, label, options: Object.entries(options).map(([value, label]) => ({ value, label })) })
  const align = () => pick('align', t('Placement'), { start: t('Left'), center: t('Centred') })

  const visible = async (c: Context<Env>) => (await q.listSections(sql)).filter((s) => c.var.who.can('section.view', s.id))
  /** The chosen section with those below it, or all, and only what this person may see. */
  const within = async (c: Context<Env>, section: string) =>
    (await visible(c)).filter((s) => !section ? forum.permissions.isAmong(s.id, c.var.who.user?.groups ?? []) : s.id === section || s.parentId === section).map((s) => s.id)

  /** The look of lists set for the whole forum, unless the block says otherwise. */
  const styleOf = <K extends 'sections' | 'topics'>(c: Context<Env>, kind: K, chosen?: string) =>
    (chosen && chosen !== 'forum' ? chosen : (c.get('draft')?.look ?? forum.themes.look)[kind])
  const Lines = async ({ title, topics }: { title: string; topics: q.Topic[] }) => {
    const more = await q.topicExtras(sql, topics.map((x) => x.id), false)
    return (
      <section class="panel">
        {title && <h2>{title}</h2>}
        <ul class="lines">
          {topics.map((x) => (
            <li>
              <Avatar name={x.author} src={more.get(x.id)?.avatar ?? null} />
              <div>
                <a href={q.topicPath(x)}>{x.title}</a>
                <p class="meta"><Author name={x.author} /> · {tn('{n} reply', '{n} replies', x.replyCount)} · <Time at={x.lastPostAt} /></p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    )
  }
  const topicBlock = (
    slug: string, name: string, description: string, fields: BlockField[], find: (data: Record<string, any>) => Partial<Parameters<typeof q.findTopics>[1]>,
  ): CoreBlock => ({
    slug, name, description, category: community,
    schema: {
      fields: [title(name), limit(5), text('section', t('Only from this section'), { type: 'section' }), ...fields],
      variants: [pick('list', t('Show as'), { lines: t('Short lines'), list: t('List'), cards: t('Cards'), compact: t('Compact') })],
    },
    render: async (data, { c, variants }) => {
      const topics = await q.findTopics(sql, { sections: await within(c, data.section), readerId: c.var.who.user?.id, limit: data.limit, ...find(data) })
      if (!topics.length) return null
      if (!variants.list || variants.list === 'lines') return <Lines title={data.title} topics={topics} />
      return <section>{data.title && <h2>{data.title}</h2>}{await topicList(forum, c, { topics, sections: await visible(c), style: styleOf(c, 'topics', variants.list) as TopicStyle })}</section>
    },
  })
  /** One "Label | address" per line, as under Forum. A line that isn't right is left out. */
  const linkLines = () => text('links', t('Links, one per line'), { type: 'textarea', help: t('Such as: Shop | https://shop.example.com') })
  const linksOf = (lines: string) => lines.split('\n').flatMap((line) => {
    const read = parseLinks(line)
    return 'links' in read ? read.links : []
  })
  const isHere = (url: string) => URL.canParse(url) && new URL(url).origin === forum.config.origin
  /** The logo of the sites together, or their name when there is none. */
  const SiteName = ({ image, name, url }: { image: string; name: string; url: string }) => {
    const shown = image ? <img src={`/images/${image}`} alt={name} /> : name
    return !shown ? null : url ? <a class="site-name" href={url}>{shown}</a> : <span class="site-name">{shown}</span>
  }
  const siteFields = () => [
    text('image', t('Logo'), { type: 'image' }), text('name', t('Name'), { help: t('Shown when there is no logo, and read aloud to people who can’t see it.') }),
  ]
  const Links = ({ links }: { links: { label: string; url: string }[] }) => <>{links.map((l) => <a href={l.url}>{l.label}</a>)}</>
  const Button = ({ label, url, quiet }: { label: string; url: string; quiet?: boolean }) =>
    label && url ? <a class={quiet ? 'button quiet' : 'button'} href={url}>{label}</a> : null
  const Picture = ({ file, alt }: { file: string; alt: string }) => <img src={`/images/${file}`} alt={alt} loading="lazy" />
  const markdown = (source: string) => raw(renderMarkdown(source))

  // Counting takes a while on a large forum, and nobody needs it to the second.
  const count = () => Promise.all([memberCounts(sql), q.countPosts(sql)])
  let counted: { at: number; result: ReturnType<typeof count> } | undefined
  const counts = () => {
    if (!counted || counted.at < Date.now() - 60_000) {
      counted = { at: Date.now(), result: count() }
      counted.result.catch(() => (counted = undefined))
    }
    return counted.result
  }

  return [
    {
      slug: 'sections', name: t('Section list'), category: community, description: t('All sections people can see'),
      schema: {
        fields: [title('')],
        variants: [pick('list', t('Show as'), { forum: t('As set under Look'), list: t('Classic list'), cards: t('Cards'), compact: t('Compact'), grouped: t('Grouped under headings') })],
      },
      render: async ({ title }, { c, variants }) => {
        const all = (await visible(c)).filter((s) => !s.extension)
        const top = all.filter((s) => !all.some((x) => x.id === s.parentId))
        return (
          <>
            {title && <h2>{title}</h2>}
            {top.length ? await sectionList(sql, c, { sections: top, all, style: styleOf(c, 'sections', variants.list) as SectionStyle }) : <p>{t('There is nothing here for you to see yet.')}</p>}
          </>
        )
      },
    },
    topicBlock('latest-topics', t('Latest topics'), t('New topics, or those with a new reply'), [
      text('order', t('Order'), { type: 'select', options: [{ value: 'active', label: t('Latest reply first') }, { value: 'new', label: t('Newest topic first') }] }),
    ], ({ order }) => ({ order })),
    topicBlock('unanswered', t('Waiting for a reply'), t('Topics nobody has replied to'), [], () => ({ order: 'new', unanswered: true })),
    topicBlock('popular-topics', t('Popular topics'), t('Topics with the most replies lately'), [
      text('days', t('From the last days'), { type: 'number', default: 30, min: 1, max: 3650 }),
    ], ({ days }) => ({ order: 'popular', days })),
    {
      slug: 'tags', name: t('Tags'), category: community, description: t('The tags used most'),
      schema: { fields: [title(t('Tags')), limit(15)] },
      render: async ({ title, limit }, { c }) => {
        const tags = await listTags(sql, (await visible(c)).map((s) => s.id), { limit })
        return tags.length ? <section class="panel">{title && <h2><a href="/tags">{title}</a></h2>}<Tags tags={tags} /></section> : null
      },
    },
    {
      slug: 'new-members', name: t('New members'), category: community, description: t('Who joined last'),
      schema: { fields: [title(t('New members')), limit(5)] },
      render: async ({ title, limit }) => {
        const members = await newMembers(sql, limit)
        return (
          <section class="panel">
            {title && <h2>{title}</h2>}
            <ul class="lines">{members.map((m) => <li><Author name={m.username} /> <span class="meta"><Time at={m.createdAt} day /></span></li>)}</ul>
          </section>
        )
      },
    },
    {
      slug: 'statistics', name: t('Statistics'), category: community, description: t('Number of members, topics and posts'),
      schema: { fields: [title(t('Statistics'))] },
      render: async ({ title }, { c }) => {
        const [members, sections] = await counts()
        const seen = sections.filter((s) => c.var.who.can('section.view', s.sectionId))
        const sum = (key: 'topics' | 'posts') => seen.reduce((n, s) => n + s[key], 0)
        return (
          <section class="panel">
            {title && <h2>{title}</h2>}
            <dl class="numbers">
              <div><dt>{t('Members')}</dt><dd>{members}</dd></div>
              <div><dt>{t('Topics')}</dt><dd>{sum('topics')}</dd></div>
              <div><dt>{t('Posts')}</dt><dd>{sum('posts')}</dd></div>
            </dl>
          </section>
        )
      },
    },
    {
      slug: 'online', name: t('Who is online'), category: community, description: t('Members seen in the last 15 minutes, except those who hide it'),
      schema: { fields: [title(t('Online now'))] },
      render: async ({ title }) => {
        const { shown, total } = await onlineMembers(sql, 30)
        if (!total) return null
        return (
          <section class="panel">
            {title && <h2>{title}</h2>}
            <p class="people">{shown.map((name) => <Author name={name} />)}{total > shown.length && <span class="meta">{t('and {n} more', { n: total - shown.length })}</span>}</p>
          </section>
        )
      },
    },
    {
      slug: 'invitation', name: t('Invitation to join'), category: community, description: t('Shown to visitors who aren’t signed in'),
      schema: {
        fields: [
          title(t('Join the conversation')), text('text', t('Text'), { type: 'textarea', default: t('Sign in to ask, answer and follow what happens.') }),
        ],
      },
      render: ({ title, text }, { member, c }) => {
        if (member) return null
        const s = forum.settings.all
        return (
          <section class="panel">
            {title && <h2>{title}</h2>}
            {markdown(text)}
            <p class="row">
              {s.signUp && !s.oidcOnly && <Button label={t('Create an account')} url="/sign-up" />}
              <Button label={t('Sign in')} url={`/sign-in?next=${encodeURIComponent(c.req.method === 'GET' ? c.req.path : '/')}`} quiet={s.signUp && !s.oidcOnly} />
            </p>
          </section>
        )
      },
    },

    {
      slug: 'banner', name: t('Welcome banner'), category: content, description: t('A large title with text, an image and buttons'),
      schema: {
        fields: [
          text('title', t('Title'), { help: t('Leave empty for “Welcome to” and the forum’s name.') }), text('text', t('Text'), { type: 'textarea' }),
          text('image', t('Image'), { type: 'image' }), text('alt', t('What the image shows'), { help: t('Read aloud to people who can’t see it. Leave empty for decoration.') }),
          text('label', t('Button')), text('url', t('Button address'), { type: 'url' }),
          text('label2', t('Second button')), text('url2', t('Second button address'), { type: 'url' }),
        ],
        variants: [pick('style', t('Style'), { plain: t('Plain'), panel: t('In a box'), accent: t('Accent colour') }), align()],
      },
      render: ({ title, text, image, alt, label, url, label2, url2 }) => (
        <section class="banner">
          <div>
            <h2>{title || t('Welcome to {name}', { name: forum.settings.all.name })}</h2>
            {text && markdown(text)}
            {((label && url) || (label2 && url2)) && <p class="row"><Button label={label} url={url} /><Button label={label2} url={url2} quiet /></p>}
          </div>
          {image && <Picture file={image} alt={alt} />}
        </section>
      ),
    },
    {
      slug: 'heading', name: t('Heading'), category: content,
      schema: { fields: [text('text', t('Text'))], variants: [pick('size', t('Size'), { large: t('Large'), small: t('Small') }), align()] },
      render: ({ text }) => (text ? <h2>{text}</h2> : null),
    },
    {
      slug: 'text', name: t('Text'), category: content,
      schema: {
        fields: [text('text', t('Text'), { type: 'textarea', help: t('You can use Markdown: **bold**, `code`, > quote, and lists.') })],
        variants: [pick('style', t('Style'), { plain: t('Plain'), panel: t('In a box') }), align()],
      },
      render: ({ text }) => (text ? markdown(text) : null),
    },
    {
      slug: 'image', name: t('Image'), category: content,
      schema: {
        fields: [
          text('image', t('Image'), { type: 'image' }), text('alt', t('What the image shows'), { help: t('Read aloud to people who can’t see it. Leave empty for decoration.') }),
          text('caption', t('Caption')), text('url', t('Link'), { type: 'url' }),
        ],
        variants: [pick('size', t('Size'), { full: t('Full width'), half: t('Half width') })],
      },
      render: ({ image, alt, caption, url }) => image && (
        <figure>
          {url ? <a href={url}><Picture file={image} alt={alt} /></a> : <Picture file={image} alt={alt} />}
          {caption && <figcaption class="meta">{caption}</figcaption>}
        </figure>
      ),
    },
    {
      slug: 'button', name: t('Button'), category: content,
      schema: { fields: [text('label', t('Text')), text('url', t('Address'), { type: 'url' })], variants: [pick('style', t('Style'), { main: t('Main'), quiet: t('Quiet') })] },
      render: ({ label, url }) => (label && url ? <a class="button" href={url}>{label}</a> : null),
    },
    {
      slug: 'buttons', name: t('Row of buttons'), category: content, description: t('Holds button blocks'),
      schema: { slots: ['buttons'], variants: [align()] },
      render: (_, { slots }) => (slots.buttons!.length ? <div class="row">{slots.buttons}</div> : null),
    },
    {
      slug: 'card', name: t('Card'), category: content,
      schema: {
        fields: [text('title', t('Title')), text('text', t('Text'), { type: 'textarea' }), text('image', t('Image'), { type: 'image' }), text('url', t('Link'), { type: 'url' })],
      },
      render: ({ title, text, image, url }) => (title || text || image) && (
        <section class="panel card">
          {image && <Picture file={image} alt="" />}
          {title && <h3>{url ? <a href={url}>{title}</a> : title}</h3>}
          {text && markdown(text)}
        </section>
      ),
    },
    {
      slug: 'cards', name: t('Cards side by side'), category: content, description: t('Holds card blocks'),
      schema: { slots: ['cards'] },
      render: (_, { slots }) => (slots.cards!.length ? <div class="tiles">{slots.cards}</div> : null),
    },
    {
      slug: 'columns', name: t('Columns'), category: layout, description: t('Two or three columns that hold other blocks'),
      schema: { slots: ['first', 'second', 'third'], variants: [pick('split', t('Widths'), { equal: t('Equal'), 'wide-first': t('First is wider'), 'wide-last': t('Last is wider') })] },
      render: (_, { slots }) => {
        const filled = Object.values(slots).filter((s) => s.length)
        return filled.length ? <div class="columns">{filled.map((s) => <div>{s}</div>)}</div> : null
      },
    },
    {
      slug: 'announcement', name: t('Announcement'), category: content, description: t('One line, with an optional link and last day'),
      schema: {
        fields: [
          text('text', t('Text')), text('label', t('Link text')), text('url', t('Link'), { type: 'url' }),
          text('until', t('Last day'), { help: t('Such as 2027-05-31. Leave empty to show it until you remove it.') }),
        ],
        variants: [pick('style', t('Style'), { accent: t('Accent colour'), panel: t('Quiet') })],
      },
      render: ({ text, label, url, until }) => {
        const past = /^\d{4}-\d{2}-\d{2}$/.test(until) && new Date().toISOString().slice(0, 10) > until
        return text && !past ? <p>{text}{label && url && <> <a href={url}>{label}</a></>}</p> : null
      },
    },
    {
      slug: 'html', name: t('HTML'), category: content, description: t('For those who know HTML. Scripts and inline styles don’t run.'),
      schema: { fields: [text('html', t('HTML'), { type: 'html' })] },
      render: ({ html }) => (html ? raw(html) : null),
    },

    {
      slug: 'brand', name: t('Logo and name'), category: site,
      schema: { variants: [pick('show', t('Show'), { both: t('Logo and name'), logo: t('Only the logo') })] },
      render: () => {
        const { logo, name } = forum.settings.all
        return <a class="brand" href="/">{logo && <img src={`/images/${logo}`} alt="" />}<span class={logo ? 'name' : undefined}>{name}</span></a>
      },
    },
    {
      slug: 'menu', name: t('Menu'), category: site, description: t('The links set under Forum'),
      schema: { fields: [text('links', t('Links'), { type: 'select', options: [{ value: 'header', label: t('Header links') }, { value: 'footer', label: t('Footer links') }] })] },
      render: ({ links }) => {
        const { headerLinks, footerLinks } = forum.settings.all
        const path = forumPath(forum)
        // With another front page, nothing else leads to the forum itself.
        const lost = path !== '/' && !headerLinks.some((l) => l.url === path)
        const list = links === 'footer' ? footerLinks : lost ? [{ label: t('Forum'), url: path }, ...headerLinks] : headerLinks
        return list.length ? <nav aria-label={links === 'footer' ? t('Footer') : t('Main')}><Links links={list} /></nav> : null
      },
    },
    {
      slug: 'site-bar', name: t('Bar shared with your other sites'), category: site, description: t('Logo and links that are the same on all your sites. Place it above the header.'),
      schema: {
        fields: [...siteFields(), text('url', t('Link'), { type: 'url' }), linkLines()],
        variants: [pick('last', t('Last link'), { plain: t('Like the others'), outlined: t('With a frame') })],
      },
      render: ({ image, name, url, links }) => {
        const list = linksOf(links)
        if (!image && !name && !list.length) return null
        return (
          <>
            <SiteName image={image} name={name} url={url} />
            {list.length > 0 && (
              <>
                <button type="button" popovertarget="site-links">{t('Menu')}</button>
                <nav id="site-links" popover="auto" aria-label={name || t('Our sites')}>
                  {list.map((l) => <a href={l.url} aria-current={isHere(l.url) ? 'true' : undefined}>{l.label}</a>)}
                </nav>
              </>
            )}
          </>
        )
      },
    },
    {
      slug: 'site-footer', name: t('Footer shared with your other sites'), category: site, description: t('Logo, a line of text and lists of links. Place it below the footer.'),
      schema: { fields: [...siteFields(), text('text', t('Text'), { type: 'textarea' })], slots: ['lists'] },
      render: ({ image, name, text }, { slots }) => (image || name || text || slots.lists!.length ? (
        <div class="wrap">
          <div><SiteName image={image} name={name} url="" />{text && markdown(text)}</div>
          {slots.lists}
        </div>
      ) : null),
    },
    {
      slug: 'link-list', name: t('List of links'), category: content, description: t('A title with links below it'),
      schema: { fields: [text('title', t('Title')), linkLines()] },
      render: ({ title, links }) => {
        const list = linksOf(links)
        return list.length ? <nav aria-label={title || undefined}>{title && <h2>{title}</h2>}<Links links={list} /></nav> : null
      },
    },
  ]
}
