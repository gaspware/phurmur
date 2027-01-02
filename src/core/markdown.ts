import MarkdownIt from 'markdown-it'
import { t } from './i18n.ts'
import { boxes, boxRules } from './boxes.ts'
import { spoilers, withoutSpoilers } from './spoiler.ts'

export type Env = {
  /** The lowercase names that exist, so only those become links. */
  members?: Set<string>
  /** What to show instead of a link that has a line to itself, by its address. */
  cards?: Map<string, string>
  /** Leaves out what is inside spoilers, for where it can't be covered. */
  hideSpoilers?: boolean
}
const MENTION = /@([\p{L}\p{N}_-]{2,30})(?![\p{L}\p{N}_-])/uy

// html: false escapes any HTML in a post, and markdown-it refuses javascript:
// and similar links. The page's Content-Security-Policy is the second barrier.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
spoilers(md)
boxRules(md)

md.inline.ruler.before('link', 'mention', (state, silent) => {
  if (state.src[state.pos] !== '@' || state.linkLevel > 0) return false
  // Not in the middle of a word, such as an email address.
  if (/[\p{L}\p{N}_./@-]/u.test(state.src[state.pos - 1] ?? ' ')) return false
  MENTION.lastIndex = state.pos
  const found = MENTION.exec(state.src)
  if (!found) return false
  if (!silent) state.push('mention', '', 0).content = found[1]!
  state.pos += found[0].length
  return true
})
md.renderer.rules.mention = (tokens, i, _options, env: any) => {
  const name = tokens[i]!.content
  const text = `@${md.utils.escapeHtml(name)}`
  return env?.members?.has(name.toLowerCase()) ? `<a class="mention" href="/u/${encodeURIComponent(name)}">${text}</a>` : text
}

md.renderer.rules.spoiler_open = () => `<span class="spoiler" tabindex="0" title="${md.utils.escapeHtml(t('Hidden text. Click to show it.'))}">`
md.renderer.rules.spoiler_block_open = (tokens, i) => `<details class="spoiler"><summary>${md.utils.escapeHtml(tokens[i]!.info || t('Hidden text'))}</summary>\n`

for (const kind of boxes) md.renderer.rules[`${kind}_open`] = (tokens, i) => {
  const title = md.utils.escapeHtml(tokens[i]!.info)
  return `<div class="md-${kind}"${kind === 'note' ? ' role="note"' : ''}>${title && `<p class="md-title">${title}</p>`}\n`
}

// A picture with a line to itself and a text in quotes after the address gets that text below it.
md.core.ruler.push('caption', (state) => {
  for (const [i, { type, children }] of state.tokens.entries()) {
    const [open, close] = [state.tokens[i - 1], state.tokens[i + 1]]
    if (type !== 'inline' || children?.length !== 1 || children[0]!.type !== 'image' || open?.type !== 'paragraph_open' || open.hidden) continue
    if (!children[0]!.attrGet('title') || !isUpload(String(children[0]!.attrGet('src') ?? ''))) continue
    open.tag = close!.tag = 'figure'
    children[0]!.meta = { caption: children[0]!.attrGet('title') }
  }
})

// Only uploaded images are shown. One from another site would tell that site who reads
// the topic, so it becomes a link.
const isUpload = (src: string) => /^\/uploads\/[0-9a-f]{32}\.(png|jpg|gif|webp)$/.test(src)
md.renderer.rules.image = (tokens, i) => {
  const token = tokens[i]!
  const src = String(token.attrGet('src') ?? '')
  const alt = md.utils.escapeHtml(token.content)
  const at = md.utils.escapeHtml(src)
  return isUpload(src)
    ? `<img src="${at}" alt="${alt}" loading="lazy">${token.meta?.caption ? `<figcaption>${md.utils.escapeHtml(String(token.meta.caption))}</figcaption>` : ''}`
    : `<a href="${at}" rel="nofollow ugc noopener">${alt || at}</a>`
}

md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  tokens[i]!.attrSet('rel', 'nofollow ugc noopener')
  // Files are named .file, and download under the name they had.
  if (/^\/uploads\/[0-9a-f]{32}\.file$/.test(String(tokens[i]!.attrGet('href')))) tokens[i]!.attrSet('class', 'file')
  return self.renderToken(tokens, i, options)
}

// The Content-Security-Policy stops inline styles, so the side a column leans to becomes a class.
for (const rule of ['th_open', 'td_open']) {
  md.renderer.rules[rule] = (tokens, i, options, _env, self) => {
    const token = tokens[i]!
    const side = /text-align:(left|center|right)/.exec(String(token.attrGet('style') ?? ''))?.[1]
    if (side) token.attrs = [['class', `align-${side}`]]
    return self.renderToken(tokens, i, options)
  }
}

// The page has its own h1 and h2, so headings in a post start at h3.
for (const rule of ['heading_open', 'heading_close'] as const) {
  md.renderer.rules[rule] = (tokens, i, options, _env, self) => {
    const token = tokens[i]!
    token.tag = `h${Math.min(6, Number(token.tag.slice(1)) + 2)}`
    return self.renderToken(tokens, i, options)
  }
}

type Tokens = ReturnType<typeof md.parse>
const { Token } = new md.core.State('', md, {})
/** Puts a few words where a spoiler was. */
function cover(tokens: Tokens): Tokens {
  const out: Tokens = []
  let inside = 0
  for (const token of tokens) {
    const open = token.type === 'spoiler_open' || token.type === 'spoiler_block_open'
    if (open && !inside) {
      const block = token.type === 'spoiler_block_open'
      const words = new Token(block ? 'html_block' : 'text', '', 0)
      words.content = block ? `<p>(${md.utils.escapeHtml(t('Hidden text'))})</p>\n` : `(${t('Hidden text')})`
      out.push(words)
    }
    if (open) inside++
    else if (token.type === 'spoiler_close' || token.type === 'spoiler_block_close') inside--
    else if (!inside) {
      if (token.children) token.children = cover(token.children)
      out.push(token)
    }
  }
  return out
}

/** The address when a paragraph is only that, written out. i is where the paragraph starts. */
function loneLink(tokens: Tokens, i: number): string | null {
  const [open, inline] = [tokens[i]!, tokens[i + 1]]
  if (open.type !== 'paragraph_open' || open.level !== 0 || inline?.children?.length !== 3) return null
  const [link] = inline.children
  return link!.type === 'link_open' && /^(linkify|autolink)$/.test(link!.markup) ? String(link!.attrGet('href')) : null
}
/** Links that have a line to themselves and go to other pages on the web. */
export const loneLinks = (source: string): string[] => {
  const tokens = md.parse(source, {})
  return [...new Set(tokens.map((_, i) => loneLink(tokens, i)).filter((x): x is string => !!x && /^https?:/.test(x)))]
}

export function renderMarkdown(source: string, env: Env = {}): string {
  let tokens = md.parse(source, env)
  if (env.hideSpoilers) tokens = cover(tokens)
  for (let i = tokens.length - 1; env.cards?.size && i >= 0; i--) {
    const card = env.cards.get(loneLink(tokens, i) ?? '')
    if (!card) continue
    const html = new Token('html_block', '', 0)
    html.content = card
    tokens.splice(i, 3, html)
  }
  return md.renderer.render(tokens, md.options, env)
}

/** The first words of a post, without quotes, tables, code and pictures. */
export function excerpt(source: string, length: number): string {
  let text = ''
  let depth = 0
  for (const token of cover(md.parse(source, {}))) {
    if (/^(blockquote|table)_open$/.test(token.type)) depth++
    if (/^(blockquote|table)_close$/.test(token.type)) depth--
    if (token.type !== 'inline' || depth) continue
    for (const child of token.children ?? []) {
      text += child.type === 'mention' ? `@${child.content}` : child.type === 'image' ? '' : child.type.endsWith('break') ? ' ' : child.content
    }
    text += ' '
    if (text.length > length * 2) break
  }
  text = text.replace(/\s+/g, ' ').trim()
  return text.length <= length ? text : `${text.slice(0, length).replace(/\s+\S*$/, '')}…`
}
/** The address of the first uploaded picture in a post. */
export const firstImage = (source: string) => /!\[[^\]]*\]\((\/uploads\/[0-9a-f]{32}\.(?:png|jpg|gif|webp))[)\s]/.exec(withoutSpoilers(source, ''))?.[1] ?? null

/** Every name after an @, also ones that turn out to be code or nobody's. */
export const possibleMentions = (source: string) => [...source.matchAll(/@([\p{L}\p{N}_-]{2,30})/gu)].map((m) => m[1]!.toLowerCase())

/** Who a post speaks to: names it mentions, and posts it quotes. What is inside a quote was said before. */
export function addressed(source: string): { names: string[]; quoted: string[] } {
  const names = new Set<string>()
  const quoted = new Set<string>()
  let depth = 0
  for (const token of md.parse(source, {})) {
    if (token.type === 'blockquote_open') depth++
    if (token.type === 'blockquote_close') depth--
    for (const child of token.children ?? []) {
      if (depth === 0 && child.type === 'mention') names.add(child.content.toLowerCase())
      const post = depth === 1 && child.type === 'link_open' && /^\/posts\/([1-9]\d{0,17})$/.exec(String(child.attrGet('href')))
      if (post) quoted.add(post[1]!)
    }
  }
  return { names: [...names], quoted: [...quoted] }
}

/** The start of a reply to someone. Quotes inside the quote are left out, and images become links. */
export const quote = (who: string, postId: string, body: string) => {
  const lines = body.split('\n').filter((line) => !/^\s*>/.test(line)).join('\n').replace(/!(\[[^\]]*\]\(\/uploads\/)/g, '$1').trim().split('\n')
  return [`[${who}](/posts/${postId})`, '', ...lines].map((line) => `> ${line}`.trimEnd()).join('\n') + '\n\n'
}
