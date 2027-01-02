import MarkdownIt from 'markdown-it'
import { MarkdownParser, MarkdownSerializer, type MarkdownSerializerState, defaultMarkdownParser, defaultMarkdownSerializer, schema as base } from 'prosemirror-markdown'
import { Schema, type Node } from 'prosemirror-model'
import { tableNodes } from 'prosemirror-tables'
import { boxes, boxRules } from '../core/boxes.ts'
import { spoilers } from '../core/spoiler.ts'

/**
 * Turns Markdown into what the visual editor shows, and back. Posts stay stored as Markdown, so
 * what comes out here must give the same page as what went in. test/editor.test.ts checks that.
 */

const upload = /^\/uploads\/[0-9a-f]{32}\.(png|jpg|gif|webp)$/
const { nodes, marks } = base.spec
const align = { default: null as string | null, getFromDOM: (dom: HTMLElement) => /align-(center|right)/.exec(dom.className)?.[1] ?? null, setDOMAttr: (value: unknown, attrs: Record<string, any>) => {
  if (value) attrs.class = `align-${value}`
} }

export const schema = new Schema({
  nodes: (nodes as any)
    // Breaks can be in headings that were written with a line under them.
    .update('heading', {
      ...nodes.get('heading' as never) as object, content: 'inline*',
      // The page has its own h1 and h2, so a post starts at h3. This is also how copied text comes back.
      parseDOM: [['h1', 1], ['h2', 1], ['h3', 1], ['h4', 2], ['h5', 3], ['h6', 4]].map(([tag, level]) => ({ tag, attrs: { level } })),
      toDOM: (node: Node) => [`h${Math.min(6, node.attrs.level + 2)}`, 0],
    })
    .update('bullet_list', { ...nodes.get('bullet_list' as never) as object, attrs: { tight: { default: true } }, parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] })
    .update('ordered_list', {
      ...nodes.get('ordered_list' as never) as object, attrs: { order: { default: 1 }, tight: { default: true } },
      parseDOM: [{ tag: 'ol', getAttrs: (dom: HTMLElement) => ({ order: Number(dom.getAttribute('start') ?? 1) || 1 }) }],
      toDOM: (node: Node) => ['ol', { start: node.attrs.order === 1 ? null : node.attrs.order }, 0],
    })
    .update('image', {
      ...nodes.get('image' as never) as object,
      // Pictures on other sites are not shown in posts, so they don't come along when pasting.
      parseDOM: [{
        tag: 'span.captioned', getAttrs: (dom: HTMLElement) => ({ src: dom.querySelector('img')?.getAttribute('src') ?? '', alt: dom.querySelector('img')?.alt ?? null, title: dom.textContent || null }),
      }, { tag: 'img[src]', getAttrs: (dom: HTMLElement) => (upload.test(dom.getAttribute('src')!) ? { src: dom.getAttribute('src'), alt: dom.getAttribute('alt') } : false) }],
      toDOM: ({ attrs: { src, alt, title } }: Node) => (upload.test(src) ? (title ? ['span', { class: 'captioned' }, ['img', { src, alt: alt ?? '' }], ['span', { class: 'caption' }, title]] : ['img', { src, alt: alt ?? '' }]) : ['span', { class: 'outside' }, alt || src]),
    })
    .addToEnd('hidden_block', {
      content: 'block+', group: 'block', defining: true, attrs: { title: { default: '' } },
      parseDOM: [
        { tag: 'div.spoiler-block', getAttrs: (dom: HTMLElement) => ({ title: dom.dataset.title ?? '' }) },
        { tag: 'details.spoiler', getAttrs: (dom: HTMLElement) => ({ title: dom.querySelector('summary')?.textContent ?? '' }) }, { tag: 'summary', ignore: true },
      ],
      toDOM: (node: Node) => ['div', { class: 'spoiler-block', 'data-title': node.attrs.title }, 0],
    })
    .append({
      ...Object.fromEntries(boxes.map((kind) => [kind, {
        content: kind === 'columns' ? 'column+' : 'block+', group: 'block', defining: true, attrs: kind === 'note' ? { title: { default: '' } } : {},
        parseDOM: [{ tag: `div.md-${kind}`, getAttrs: (dom: HTMLElement) => (kind === 'note' ? { title: dom.dataset.title ?? dom.querySelector(':scope > .md-title')?.textContent ?? '' } : null) }, ...(kind === 'note' ? [{ tag: 'p.md-title', ignore: true }] : [])],
        toDOM: (node: Node) => ['div', { class: `md-${kind}`, 'data-title': node.attrs.title || null }, 0],
      }])),
      column: { content: 'block+', defining: true, selectable: false, parseDOM: [{ tag: 'div', context: 'columns/' }], toDOM: () => ['div', 0] },
    })
    .append(tableNodes({ tableGroup: 'block', cellContent: 'paragraph', cellAttributes: { align } })),
  marks: (marks as any).update('link', {
    ...marks.get('link' as never) as object,
    // Other kinds of addresses don't become links in a post either.
    parseDOM: [{ tag: 'a[href]', getAttrs: (dom: HTMLElement) => (/^(https?:|mailto:|\/)/i.test(dom.getAttribute('href')!) ? { href: dom.getAttribute('href'), title: dom.getAttribute('title') } : false) }],
  }).append({
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }], toDOM: () => ['s', 0] },
    // First, so it goes around links and bold text.
  }).prepend({
    spoiler: { parseDOM: [{ tag: 'span.spoiler' }], toDOM: () => ['span', { class: 'spoiler' }, 0] },
  }),
})

const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
spoilers(md)
boxRules(md)
const parser = new MarkdownParser(schema, md, {
  ...defaultMarkdownParser.tokens,
  softbreak: { node: 'hard_break' }, hardbreak: { node: 'hard_break' }, s: { mark: 'strike' },
  spoiler: { mark: 'spoiler' }, spoiler_block: { block: 'hidden_block', getAttrs: (token) => ({ title: token.info }) },
  ...Object.fromEntries(boxes.map((kind) => [kind, { block: kind, getAttrs: (token: { info: string }) => (kind === 'note' ? { title: token.info } : null) }])), column: { block: 'column' },
  table: { block: 'table' }, tr: { block: 'table_row' }, thead: { ignore: true }, tbody: { ignore: true },
  // As written, because Markdown in a description isn't shown.
  image: { node: 'image', getAttrs: (token) => ({ src: token.attrGet('src'), title: token.attrGet('title') || null, alt: token.content || null }) },
  th: { block: 'table_header' }, td: { block: 'table_cell' },
})
for (const [token, type] of [['th', 'table_header'], ['td', 'table_cell']] as const) {
  const handlers = (parser as any).tokenHandlers as Record<string, (state: any, token: any) => void>
  handlers[`${token}_open`] = (state, { attrs }) => {
    const side = /center|right/.exec(attrs?.[0]?.[1] ?? '')?.[0] ?? null
    state.openNode(schema.nodes[type], { align: side })
    state.openNode(schema.nodes.paragraph)
  }
  handlers[`${token}_close`] = (state) => {
    state.closeNode()
    state.closeNode()
  }
}
export const toDoc = (text: string): Node => parser.parse(text)

// Written as they are: names, and addresses that become links by themselves.
const asIs = /(?<![\p{L}\p{N}_./@-])@[\p{L}\p{N}_-]{2,30}|\bhttps?:\/\/[^\s<>]+/gu
/** Puts a \ before what would otherwise mean something in Markdown. */
export function escape(text: string, atStart: boolean): string {
  let out = ''
  let at = 0
  const plain = (s: string, before: string, after: string) => s
    .replace(/[\\`*[\]~]/g, '\\$&')
    .replace(/_/g, (c, i: number) => (/[\p{L}\p{N}]/u.test(s[i - 1] ?? before) && /[\p{L}\p{N}]/u.test(s[i + 1] ?? after) ? c : `\\${c}`))
    .replace(/&(?=#?\w+;)/g, '\\&').replace(/\|(?=\|[^\s|])/g, '\\|').replace(/<(?=[a-z][^\s<>]*[:@]|$)/gi, '\\<')
  for (const m of text.matchAll(asIs)) {
    out += plain(text.slice(at, m.index), text[at - 1] ?? ' ', m[0][0]!) + m[0]
    at = m.index + m[0].length
  }
  out += plain(text.slice(at), text[at - 1] ?? ' ', ' ')
  if (!atStart) return out
  return out.replace(/^\s+/, '').replace(/^(?=[-+](\s|$)|>|#{1,6}(\s|$)|:::|=+\s*$|[|:]?\s*:?-+[-|:\s]*$)/, '\\').replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
}

type Inner = MarkdownSerializerState & { inlineContext: { text: string } | null; inAutolink?: boolean; closed: Node | null }
const lineStart = (state: MarkdownSerializerState) => /(^|\n)$/.test((state as Inner).inlineContext?.text ?? '')
/** More colons than any box inside it has. */
function colons(node: Node): string {
  let most = 3
  node.descendants((inner) => {
    if (!(boxes as readonly string[]).includes(inner.type.name)) return
    most = Math.max(most, colons(inner).length)
    return false
  })
  return ':'.repeat(most + 1)
}
/** What is between two lines with colons. */
function within(state: MarkdownSerializerState, node: Node) {
  state.ensureNewLine()
  state.renderContent(node)
  // Otherwise an empty line comes before the end.
  ;(state as Inner).closed = null
  state.ensureNewLine()
}
let hidden = false
const { link } = defaultMarkdownSerializer.marks as unknown as { link: { open: Function; close: Function } }
const serializer = new MarkdownSerializer({
  ...defaultMarkdownSerializer.nodes,
  text: (state, node) => state.text((state as Inner).inAutolink ? node.text! : escape(node.text!, lineStart(state)), false),
  bullet_list: (state, node) => state.renderList(node, '  ', () => '- '),
  horizontal_rule: (state, node) => {
    state.write('---')
    state.closeBlock(node)
  },
  image: (state, { attrs: { src, alt, title } }) => state.write(`![${alt ?? ''}](${src.replace(/[()]/g, '\\$&')}${title ? ` "${title.replace(/"/g, '\\"')}"` : ''})`),
  // A new line in a post is a new line on the page.
  hard_break: (state, node, parent, index) => {
    let next = index + 1
    while (next < parent.childCount && parent.child(next).type === node.type) next++
    if (next === parent.childCount || lineStart(state)) return
    state.write(parent.type.name === 'heading' ? ' ' : '\n')
  },
  hidden_block: (state, node) => {
    // The end of one inside another would be the end of both.
    if (hidden) return state.renderContent(node)
    hidden = true
    state.write(`:::spoiler ${node.attrs.title}`.trimEnd())
    within(state, node)
    state.write(':::')
    hidden = false
    state.closeBlock(node)
  },
  ...Object.fromEntries(boxes.map((kind) => [kind, (state: MarkdownSerializerState, node: Node) => {
    const fence = colons(node)
    state.write(`${fence}${kind} ${node.attrs.title ?? ''}`.trimEnd())
    if (kind === 'columns') node.forEach((column, _, i) => {
      if (i) state.write(`${fence}next`)
      within(state, column)
    })
    else within(state, node)
    state.write(fence)
    state.closeBlock(node)
  }])),
  column: (state, node) => state.renderContent(node),
  table: (state, node) => {
    const lines: string[] = []
    node.forEach((row, _, i) => {
      const cells: string[] = []
      row.forEach((cell) => {
        const text = serializer.serialize(schema.node('doc', null, [cell.firstChild!]))
        cells.push(text.replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|'), ...Array(cell.attrs.colspan - 1).fill(''))
      })
      lines.push(`| ${cells.join(' | ')} |`)
      if (i > 0) return
      const sides: string[] = []
      row.forEach((cell) => sides.push(...Array(cell.attrs.colspan).fill({ center: ':-:', right: '--:' }[cell.attrs.align as string] ?? '---')))
      lines.push(`| ${sides.join(' | ')} |`)
    })
    for (const [i, line] of lines.entries()) {
      state.write(line)
      if (i < lines.length - 1) state.ensureNewLine()
    }
    state.closeBlock(node)
  },
}, {
  ...defaultMarkdownSerializer.marks,
  spoiler: { open: '||', close: '||', mixable: true, expelEnclosingWhitespace: true },
  strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
  link: {
    mixable: true,
    open: (state: MarkdownSerializerState, mark: any, parent: Node, index: number) => {
      const open = link.open(state, mark, parent, index)
      return open === '<' && bare(parent, index) ? '' : open
    },
    close: (state: MarkdownSerializerState, mark: any, parent: Node, index: number) => {
      const close = link.close(state, mark, parent, index)
      return close === '>' && bare(parent, index - 1) ? '' : close
    },
  },
})
/** Whether an address that links to itself can stand without < and > around it. */
function bare(parent: Node, index: number): boolean {
  const text = parent.child(index).text!
  const beside = (i: number, edge: RegExp) => i < 0 || i >= parent.childCount || !parent.child(i).isText || edge.test(parent.child(i).text!)
  return /^https?:\/\/[^\s<>()[\]*_~`\\]+[\p{L}\p{N}/]$/u.test(text) && beside(index - 1, /\s$/) && beside(index + 1, /^\s/)
}

export const toMarkdown = (doc: Node): string => serializer.serialize(doc).trim()
