import { baseKeymap, chainCommands, createParagraphNear, exitCode, lift, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { history, redo, undo } from 'prosemirror-history'
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules'
import { keymap } from 'prosemirror-keymap'
import { Fragment, Slice, type MarkType, type Node, type NodeType } from 'prosemirror-model'
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list'
import { type Command, EditorState, NodeSelection, Plugin, Selection, TextSelection, type Transaction } from 'prosemirror-state'
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow, deleteTable, goToNextCell, isInTable, tableEditing } from 'prosemirror-tables'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { schema, toDoc, toMarkdown } from './markdown.ts'

/** What public/write.js adds to the form, and what it uses from here. */
type WriteForm = HTMLFormElement & {
  addFiles?: (files: File[]) => void
  visual?: { insert: (markdown: string, atEnd?: boolean) => void }
}

const { nodes: n, marks: m } = schema as unknown as { nodes: Record<string, NodeType>; marks: Record<string, MarkType> }
const texts = JSON.parse(document.getElementById('write-texts')?.textContent ?? '{}') as Record<string, string>
const t = (text: string) => texts[text] ?? text

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (globalThis.Node | string)[]) {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  el.append(...children)
  return el
}

// What the keys and buttons do

const within = (state: EditorState, type: NodeType) => {
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === type) return d
  return 0
}
const markOn = ({ selection: { from, to, empty, $from }, storedMarks, doc }: EditorState, type: MarkType) =>
  (empty ? !!type.isInSet(storedMarks ?? $from.marks()) : doc.rangeHasMark(from, to, type))

const toggleBlock = (type: NodeType, attrs?: object): Command => (state, dispatch) => {
  const { parent } = state.selection.$from
  const on = parent.type === type && (!attrs || parent.hasMarkup(type, { ...parent.attrs, ...attrs }))
  return setBlockType(on ? n.paragraph! : type, on ? undefined : attrs)(state, dispatch)
}
const toggleWrap = (type: NodeType): Command => (state, dispatch) => (within(state, type) ? lift : wrapIn(type))(state, dispatch)
const toggleList = (type: NodeType): Command => (state, dispatch) => {
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d)
    if (node.type === type) return liftListItem(n.list_item!)(state, dispatch)
    if (node.type === n.bullet_list || node.type === n.ordered_list) {
      dispatch?.(state.tr.setNodeMarkup($from.before(d), type))
      return true
    }
  }
  return wrapInList(type)(state, dispatch)
}
const addBreak: Command = (state, dispatch) => {
  if (state.selection.$from.parent.type.spec.code) return false
  dispatch?.(state.tr.replaceSelectionWith(n.hard_break!.create(), true).scrollIntoView())
  return true
}
/** Enter on an empty last line leaves a code block. */
const leaveCode: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection
  const { parent } = $from
  if (!empty || !parent.type.spec.code || $from.parentOffset < parent.content.size || !parent.textContent.endsWith('\n')) return false
  if (dispatch && view) {
    dispatch(state.tr.delete($from.pos - 1, $from.pos))
    exitCode(view.state, view.dispatch)
  }
  return true
}
/** Backspace at the start of a heading or code block makes it a plain paragraph first. */
const plainFirst: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  return empty && $from.parentOffset === 0 && ($from.parent.type === n.heading || $from.parent.type === n.code_block) && setBlockType(n.paragraph!)(state, dispatch)
}
/** Hides a few words in a line, or whole blocks. */
const toggleSpoiler: Command = (state, dispatch) => {
  const { selection: { empty, $from, $to } } = state
  const words = !empty && $from.sameParent($to) && $from.parent.type !== n.code_block
  if (words || markOn(state, m.spoiler!)) return toggleMark(m.spoiler!)(state, dispatch)
  return toggleWrap(n.hidden_block!)(state, dispatch)
}
const cell = (type: NodeType) => type.createAndFill()!
const addTable: Command = (state, dispatch) => {
  if (isInTable(state)) return false
  const row = (type: NodeType) => n.table_row!.create(null, [cell(type), cell(type)])
  const table = n.table!.create(null, [row(n.table_header!), row(n.table_cell!), row(n.table_cell!)])
  if (dispatch) {
    const { tr, at } = putBlocks(state, Fragment.from(table))
    dispatch(tr.setSelection(Selection.near(tr.doc.resolve(at + 1))).scrollIntoView())
  }
  return true
}
/** Down to the next row, which is made when there is none. */
const nextRow: Command = (state, dispatch) => {
  const depth = within(state, n.table_row!)
  if (!depth) return false
  const { $from } = state.selection
  const column = $from.index(depth)
  const table = $from.node(depth - 1)
  const index = $from.index(depth - 1)
  let { tr } = state
  let after = $from.after(depth)
  const cells: Node[] = []
  $from.node(depth).forEach((c) => void cells.push(n.table_cell!.createAndFill({ align: c.attrs.align })!))
  if (index === table.childCount - 1) tr = tr.insert(after, n.table_row!.create(null, cells))
  const row = tr.doc.nodeAt(after)!
  for (let i = 0; i < Math.min(column, row.childCount - 1); i++) after += row.child(i).nodeSize
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(after + 2))).scrollIntoView())
  return true
}

/** Removes a row or column, or the table with its last one. The cursor stays in the table. */
const less = (state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, around: NodeType, remove: Command) => {
  if (state.selection.$from.node(within(state, around)).childCount < 2) return deleteTable(state, dispatch)
  const start = state.selection.$from.start(within(state, n.table!))
  return remove(state, dispatch && ((tr) => {
    const { $from } = tr.selection
    const end = start + tr.doc.resolve(start).parent.content.size
    dispatch($from.pos > start && $from.pos < end ? tr : tr.setSelection(Selection.near(tr.doc.resolve(end - 2), -1)))
  }))
}

/** Puts blocks where the cursor is: instead of an empty paragraph, or below the block it is in. at is where they start. */
function putBlocks(state: EditorState, content: Fragment, atEnd = false) {
  const { tr } = state
  const $at = atEnd ? state.doc.resolve(state.doc.content.size) : state.selection.$to
  let from = $at.pos
  let to = $at.pos
  // Cells hold one paragraph, so what is put in goes below the table.
  const table = atEnd ? 0 : within(state, n.table!)
  const depth = table || $at.depth
  if (depth) [from, to] = [$at.after(depth), $at.after(depth)]
  const empty = (node: Node | null | undefined) => node?.type === n.paragraph && !node?.childCount
  const last = depth ? (table ? null : $at.parent) : state.doc.lastChild
  if (empty(last)) from = to - last!.nodeSize
  tr.replaceWith(from, to, content)
  const end = from + content.size
  if (tr.doc.resolve(end).nodeAfter?.type !== n.paragraph) tr.insert(end, n.paragraph!.create())
  tr.setSelection(TextSelection.near(tr.doc.resolve(end + 1)))
  return { tr, at: from }
}

const markRule = (pattern: RegExp, type: MarkType) => new InputRule(pattern, (state, match, start, end) => {
  const [all, before, text] = match as unknown as [string, string, string]
  const from = start + before.length
  // Keeps other marks of the text, and leaves the new one off for what is typed next.
  const width = (all.length - before.length - text.length) / 2
  const typed = end - from
  const close = typed - width - text.length
  const tr = state.tr
  if (close > 0) tr.delete(end - close, end)
  return tr.delete(from, from + width).addMark(from, from + text.length, type.create()).removeStoredMark(type)
})
const rules = inputRules({ rules: [
  textblockTypeInputRule(/^(#{1,6})\s$/, n.heading!, (match) => ({ level: match[1]!.length })),
  textblockTypeInputRule(/^```$/, n.code_block!),
  wrappingInputRule(/^\s*>\s$/, n.blockquote!),
  wrappingInputRule(/^\s*[-*]\s$/, n.bullet_list!),
  wrappingInputRule(/^(\d{1,4})[.)]\s$/, n.ordered_list!, (match) => ({ order: Number(match[1]) }), (match, node) => node.childCount + node.attrs.order === Number(match[1])),
  new InputRule(/^---$/, (state, _match, start) => {
    const $start = state.doc.resolve(start)
    if ($start.depth !== 1 || $start.parent.content.size > 2) return null
    const at = $start.before()
    const tr = state.tr.replaceWith(at, $start.after(), [n.horizontal_rule!.create(), n.paragraph!.create()])
    return tr.setSelection(TextSelection.create(tr.doc, at + 2))
  }),
  markRule(/(^|[\s(])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, m.strong!),
  markRule(/(^|[\s(])\*([^*\s](?:[^*]*[^*\s])?)\*$/, m.em!),
  markRule(/(^|[\s(])~~([^~\s](?:[^~]*[^~\s])?)~~$/, m.strike!),
  markRule(/(^|[\s(])\|\|([^|\s](?:[^|]*[^|\s])?)\|\|$/, m.spoiler!),
  markRule(/(^|[\s(])`([^`]+)`$/, m.code!),
] })

/** Names and addresses look like the links they become. */
const live = new Plugin({
  props: {
    decorations: ({ doc }) => {
      const found: Decoration[] = []
      doc.descendants((node, pos, parent) => {
        if (!node.isText || parent?.type.spec.code || node.marks.some((x) => x.type === m.code || x.type === m.link)) return
        for (const x of node.text!.matchAll(/(?<![\p{L}\p{N}_./@-])@[\p{L}\p{N}_-]{2,30}|\bhttps?:\/\/[^\s<>]*[^\s<>.,;:!?)]/gu)) {
          found.push(Decoration.inline(pos + x.index, pos + x.index + x[0].length, { class: x[0].startsWith('@') ? 'mention' : 'address' }))
        }
      })
      return DecorationSet.create(doc, found)
    },
  },
})
/** Markdown has one heading row per table. And there is always a line to go on writing on, also after a table or picture. */
const tidy = new Plugin({
  appendTransaction: (transactions, _old, state) => {
    if (!transactions.some((x) => x.docChanged)) return null
    const { tr } = state
    state.doc.descendants((node, pos) => {
      if (node.type !== n.table) return !node.isTextblock
      node.forEach((row, offset, i) => row.forEach((x, inside) => {
        const type = i === 0 ? n.table_header : n.table_cell
        if (x.type !== type) tr.setNodeMarkup(pos + 1 + offset + 1 + inside, type, x.attrs)
      }))
      return false
    })
    if (state.doc.lastChild!.type !== n.paragraph) tr.insert(tr.doc.content.size, n.paragraph!.create())
    return tr.docChanged ? tr : null
  },
})

// The buttons

const icons: Record<string, string> = {
  link: 'M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1-1',
  bullets: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  numbers: 'M10 6h10M10 12h10M10 18h10M4 4.5 5.5 4v5M4 14.5c2.500-1.500 3 .5 0 4.500h3',
  quote: 'M5 17c3-1 4-3 4-6H4V6h6v5M14 17c3-1 4-3 4-6h-5V6h6v5',
  code: 'm8 7-5 5 5 5M16 7l5 5-5 5',
  block: 'M4 5h16v14H4zM10 10l-2 2 2 2M14 10l2 2-2 2',
  table: 'M4 5h16v14H4zM4 10h16M4 14.500h16M12 5v14',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4M15.500 9h.01',
  file: 'M14 4H6v16h12V8zM14 4v4h4M9 13h6M9 16.500h6',
  hide: 'M3 12s3.500-6 9-6 9 6 9 6-3.500 6-9 6-9-6-9-6ZM5 20 19 4',
  undo: 'M8 6 4 10l4 4M4 10h10a5 5 0 0 1 0 10h-3',
  redo: 'm16 6 4 4-4 4M20 10H10a5 5 0 0 0 0 10h3',
}
function icon(name: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'svg')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', icons[name]!)
  svg.append(path)
  return svg
}
type Tool = { label: string; face: globalThis.Node; run: Command; on?: (state: EditorState) => boolean; keys?: string }

const remembered = {
  get plain() {
    try { return localStorage.getItem('plain-text') === 'yes' } catch { return false }
  },
  set plain(value: boolean) {
    try { localStorage.setItem('plain-text', value ? 'yes' : 'no') } catch { /* Only for this page, then. */ }
  },
}

function start(form: WriteForm) {
  const body = form.elements.namedItem('body') as HTMLTextAreaElement
  const label = form.querySelector<HTMLLabelElement>('label[for=body]')!
  label.id = 'body-label'
  const mac = /Mac|iP/.test(navigator.platform)
  const small = (text: string, tag: 'b' | 'i' | 's' | 'span' = 'span') => h(tag, {}, text)
  const isBlock = (type: NodeType, attrs: object = {}) => ({ selection: { $from: { parent } } }: EditorState) => parent.type === type && Object.entries(attrs).every(([k, v]) => parent.attrs[k] === v)
  const inside = (type: NodeType) => (state: EditorState) => within(state, type) > 0

  const openLink: Command = (_state, _dispatch, view) => {
    showLink(view!)
    return true
  }
  const pickImage: Command = () => {
    (form.elements.namedItem('image') as HTMLInputElement).click()
    return true
  }
  const pickFile: Command = () => {
    (form.elements.namedItem('file') as HTMLInputElement).click()
    return true
  }
  const tools: Tool[][] = [
    [
      { label: 'Large heading', face: small('H1'), run: toggleBlock(n.heading!, { level: 1 }), on: isBlock(n.heading!, { level: 1 }) },
      { label: 'Small heading', face: small('H2'), run: toggleBlock(n.heading!, { level: 2 }), on: isBlock(n.heading!, { level: 2 }) },
      { label: 'Bold', face: small('B', 'b'), run: toggleMark(m.strong!), on: (s) => markOn(s, m.strong!), keys: 'B' },
      { label: 'Italic', face: small('I', 'i'), run: toggleMark(m.em!), on: (s) => markOn(s, m.em!), keys: 'I' },
      { label: 'Strikethrough', face: small('S', 's'), run: toggleMark(m.strike!), on: (s) => markOn(s, m.strike!) },
      { label: 'Link', face: icon('link'), run: openLink, on: (s) => markOn(s, m.link!), keys: 'K' },
    ],
    [
      { label: 'Bulleted list', face: icon('bullets'), run: toggleList(n.bullet_list!), on: inside(n.bullet_list!) },
      { label: 'Numbered list', face: icon('numbers'), run: toggleList(n.ordered_list!), on: inside(n.ordered_list!) },
      { label: 'Quote', face: icon('quote'), run: toggleWrap(n.blockquote!), on: inside(n.blockquote!) },
      { label: 'Hidden text', face: icon('hide'), run: toggleSpoiler, on: (s) => markOn(s, m.spoiler!) || within(s, n.hidden_block!) > 0 },
      { label: 'Code', face: icon('code'), run: toggleMark(m.code!), on: (s) => markOn(s, m.code!), keys: 'E' },
      { label: 'Code block', face: icon('block'), run: toggleBlock(n.code_block!), on: isBlock(n.code_block!) },
      { label: 'Table', face: icon('table'), run: addTable },
      ...(form.dataset.images ? [{ label: 'Image', face: icon('image'), run: pickImage }] : []),
      ...(form.dataset.files ? [{ label: 'File', face: icon('file'), run: pickFile }] : []),
    ],
    [
      { label: 'Undo', face: icon('undo'), run: undo, keys: 'Z' },
      { label: 'Redo', face: icon('redo'), run: redo },
    ],
  ]

  const bar = h('div', { class: 'editor-bar', role: 'toolbar', 'aria-label': t('Text tools'), 'aria-controls': 'visual' })
  // Shown while the cursor is in a table, a link is written, or a picture is chosen.
  const extra = h('div', { class: 'editor-extra', hidden: '' })
  const suggestions = h('ul', { class: 'suggestions', role: 'listbox', id: 'suggestions', 'aria-label': t('Members'), hidden: '' })
  const place = h('div', { class: 'body' })
  const box = h('div', { class: 'editor-box' }, bar, extra, place, suggestions)
  const swap = h('button', { type: 'button', class: 'link swap' })

  /** A click must not take the cursor out of the text. */
  const press = (button: HTMLElement, run: () => void) => {
    button.addEventListener('mousedown', (e) => e.preventDefault())
    button.addEventListener('click', run)
  }
  const buttons: { tool: Tool; button: HTMLButtonElement }[] = []
  for (const group of tools) {
    const part = h('div')
    for (const tool of group) {
      const name = t(tool.label) + (tool.keys ? ` (${mac ? '⌘' : 'Ctrl+'}${tool.keys})` : '')
      const button = h('button', { type: 'button', title: name, 'aria-label': t(tool.label), tabindex: '-1' }, tool.face)
      press(button, () => {
        tool.run(view.state, view.dispatch, view)
        if (![openLink, pickImage, pickFile].includes(tool.run)) view.focus()
      })
      buttons.push({ tool, button })
      part.append(button)
    }
    bar.append(part)
  }
  buttons[0]!.button.tabIndex = 0
  // One stop for Tab, and arrows between the buttons, as toolbars work elsewhere.
  bar.addEventListener('keydown', (e) => {
    const all = buttons.map((x) => x.button)
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key]
    if (at < 0 || to === undefined) return
    e.preventDefault()
    const next = all[(to + all.length) % all.length]!
    all[at]!.tabIndex = -1
    next.tabIndex = 0
    next.focus()
  })

  // Links

  let linking = false
  function showLink(view: EditorView) {
    linking = true
    const { state } = view
    const { from, $from } = state.selection
    const mark = state.doc.rangeHasMark(from, state.selection.to, m.link!) || m.link!.isInSet($from.marks())
      ? (m.link!.isInSet($from.marks()) || m.link!.isInSet(state.doc.nodeAt(from)?.marks ?? [])) : null
    const input = h('input', { type: 'url', placeholder: 'https://', 'aria-label': t('Address of the link') })
    if (mark) input.value = mark.attrs.href
    const done = () => {
      linking = false
      view.focus()
      drawExtra()
    }
    /** The whole link when the cursor is only inside it. */
    const range = () => {
      const { from, to, empty, $from } = view.state.selection
      if (!empty || !mark) return { from, to }
      let [a, b] = [$from.index(), $from.index()]
      const { parent } = $from
      const has = (i: number) => i >= 0 && i < parent.childCount && !!mark.isInSet(parent.child(i).marks)
      if (!has(a)) b = --a
      while (has(a - 1)) a--
      while (has(b + 1)) b++
      let pos = $from.start()
      for (let i = 0; i < a; i++) pos += parent.child(i).nodeSize
      const start = pos
      for (let i = a; i <= b; i++) pos += parent.child(i).nodeSize
      return { from: start, to: pos }
    }
    const add = () => {
      let href = input.value.trim()
      if (!href) return done()
      if (!/^([a-z][a-z0-9+.-]*:|[/#])/i.test(href)) href = href.includes('@') && !href.includes('/') ? `mailto:${href}` : `https://${href}`
      const { from, to } = range()
      const link = m.link!.create({ href })
      view.dispatch(from === to ? view.state.tr.replaceSelectionWith(schema.text(href, [link]), false)
        : view.state.tr.removeMark(from, to, m.link!).addMark(from, to, link))
      done()
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        add()
      } else if (e.key === 'Escape') done()
    })
    const ok = h('button', { type: 'button' }, t('Add link'))
    press(ok, add)
    extra.replaceChildren(input, ok)
    if (mark) {
      const off = h('button', { type: 'button' }, t('Remove link'))
      press(off, () => {
        const { from, to } = range()
        view.dispatch(view.state.tr.removeMark(from, to, m.link!))
        done()
      })
      extra.append(off)
    }
    extra.hidden = false
    input.focus()
  }

  let shown = ''
  /** The second row of tools, for where the cursor is. */
  function drawExtra() {
    if (linking) return
    const { state } = view
    const { selection } = state
    const image = selection instanceof NodeSelection && selection.node.type === n.image ? selection : null
    const now = image ? `image ${image.from}` : isInTable(state) ? 'table' : within(state, n.hidden_block!) ? `spoiler ${state.selection.$from.before(within(state, n.hidden_block!))}` : ''
    if (now === shown && extra.childElementCount > 0 === !!now) return
    shown = now
    extra.hidden = !now
    extra.replaceChildren()
    const add = (label: string, run: Command) => {
      const button = h('button', { type: 'button' }, t(label))
      press(button, () => {
        run(view.state, view.dispatch, view)
        view.focus()
      })
      extra.append(button)
    }
    if (image) {
      const input = h('input', { type: 'text', maxlength: '200', placeholder: t('Describe the picture for those who can’t see it'), 'aria-label': t('Describe the picture for those who can’t see it') })
      input.value = image.node.attrs.alt ?? ''
      input.addEventListener('input', () => {
        const { tr } = view.state
        tr.setNodeMarkup(image.from, undefined, { ...image.node.attrs, alt: input.value.replace(/[[\]\\]/g, '') })
        view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, image.from)))
      })
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        view.focus()
      })
      extra.append(input)
      add('Remove picture', (s, d) => {
        d?.(s.tr.deleteSelection())
        return true
      })
    } else if (now.startsWith('spoiler')) {
      const at = Number(now.split(' ')[1])
      const input = h('input', { type: 'text', maxlength: '100', placeholder: t('What is hidden here? Everyone sees this.'), 'aria-label': t('What is hidden here? Everyone sees this.') })
      input.value = state.doc.nodeAt(at)!.attrs.title
      input.addEventListener('input', () => view.dispatch(view.state.tr.setNodeMarkup(at, undefined, { title: input.value.trim() })))
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        view.focus()
      })
      extra.append(input)
    } else if (now) {
      add('Add row', addRowAfter)
      add('Add column', addColumnAfter)
      add('Remove row', (s, d) => less(s, d, n.table!, deleteRow))
      add('Remove column', (s, d) => less(s, d, n.table_row!, deleteColumn))
      add('Remove table', deleteTable)
    }
  }

  // Names after an @

  let names: string[] = []
  let chosen = 0
  let asked = ''
  let timer: ReturnType<typeof setTimeout>
  const typing = ({ selection: { $from, empty } }: EditorState) => {
    if (!empty || $from.parent.type.spec.code) return null
    return /(?:^|[\s(])@([\p{L}\p{N}_-]{1,30})$/u.exec($from.parent.textBetween(0, $from.parentOffset, '\n', ' '))?.[1] ?? null
  }
  const closeNames = () => {
    names = []
    suggestions.hidden = true
    view.dom.removeAttribute('aria-activedescendant')
  }
  const drawNames = (people: { name: string; avatar: string | null }[]) => {
    suggestions.replaceChildren(...people.map(({ name, avatar }, i) => {
      const face = h('span', { class: 'avatar', 'aria-hidden': 'true' }, avatar ? h('img', { src: avatar, alt: '' }) : name[0]!.toUpperCase())
      const item = h('li', { role: 'option', id: `suggestion-${i}`, 'aria-selected': String(i === chosen) }, face, name)
      press(item, () => putName(name))
      return item
    }))
    suggestions.hidden = !people.length
    if (!people.length) return
    view.dom.setAttribute('aria-activedescendant', `suggestion-${chosen}`)
    const at = view.coordsAtPos(view.state.selection.from)
    const around = box.getBoundingClientRect()
    Object.assign(suggestions.style, { top: `${at.bottom - around.top + 4}px`, left: `${Math.max(4, Math.min(at.left - around.left, around.width - 210))}px` })
  }
  const putName = (name: string) => {
    const { from } = view.state.selection
    view.dispatch(view.state.tr.insertText(`${name} `, from - (typing(view.state)?.length ?? 0), from))
    closeNames()
    view.focus()
  }
  const suggest = () => {
    const word = typing(view.state)
    if (word === asked) return
    asked = word ?? ''
    clearTimeout(timer)
    if (!word) return closeNames()
    timer = setTimeout(async () => {
      try {
        const res = await fetch(`/members/suggest?q=${encodeURIComponent(word)}`)
        const people = res.ok ? await res.json() as { name: string; avatar: string | null }[] : []
        if (word !== typing(view.state)) return
        names = people.map((p) => p.name)
        chosen = 0
        drawNames(people)
      } catch { /* The name can still be written out. */ }
    }, 150)
  }
  const nameKeys = (e: KeyboardEvent) => {
    if (!names.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      chosen = (chosen + (e.key === 'ArrowDown' ? 1 : -1) + names.length) % names.length
      for (const [i, item] of [...suggestions.children].entries()) item.setAttribute('aria-selected', String(i === chosen))
      view.dom.setAttribute('aria-activedescendant', `suggestion-${chosen}`)
    } else if (e.key === 'Enter' || e.key === 'Tab') putName(names[chosen]!)
    else if (e.key === 'Escape') closeNames()
    else return false
    return true
  }

  // The editor

  const publish: Command = () => {
    form.requestSubmit(form.querySelector<HTMLButtonElement>('button:not([name], [type=button])'))
    return true
  }
  const plugins = [
    rules,
    keymap({
      'Mod-b': toggleMark(m.strong!), 'Mod-i': toggleMark(m.em!), 'Mod-e': toggleMark(m.code!), 'Mod-k': openLink,
      'Mod-z': undo, 'Shift-Mod-z': redo, 'Mod-y': redo, 'Mod-Enter': publish,
      'Shift-Enter': addBreak, Backspace: plainFirst,
      Enter: chainCommands(nextRow, leaveCode, splitListItem(n.list_item!)),
      Tab: chainCommands(goToNextCell(1), sinkListItem(n.list_item!)), 'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(n.list_item!)),
    }),
    keymap({ ...baseKeymap, 'Mod-Enter': createParagraphNear }),
    dropCursor(), gapCursor(), history(), tableEditing(), live, tidy,
  ]
  const fresh = (text: string) => EditorState.create({ doc: toDoc(text), plugins })
  let written = ''
  /** What may be added here. Without permission for files that is only pictures. */
  const filesOf = (data: DataTransfer | null) => [...(data?.files ?? [])].filter((f) => (/^image\/(png|jpeg|webp|gif)$/.test(f.type) ? form.dataset.images : form.dataset.files))
  const view: EditorView = new EditorView(place, {
    state: fresh(body.value),
    attributes: (state) => ({
      id: 'visual', role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': 'body-label',
      'data-hint': t('Write here. Type @ to mention someone.'),
      class: state.doc.childCount === 1 && state.doc.firstChild!.type === n.paragraph && !state.doc.firstChild!.childCount ? 'empty' : '',
    }),
    dispatchTransaction(tr: Transaction) {
      view.updateState(view.state.apply(tr))
      if (tr.docChanged) save()
      draw()
    },
    handleKeyDown: (_view, e) => nameKeys(e),
    handleDOMEvents: { blur: () => void setTimeout(closeNames, 150) },
    // Pasted Markdown becomes what it means. An address on top of chosen words makes them a link.
    clipboardTextParser: (text, $context, plain) => (plain || $context.parent.type.spec.code ? new Slice(Fragment.from(text.split(/\n+/).filter(Boolean).map((line) => n.paragraph!.create(null, schema.text(line)))), 1, 1) : Slice.maxOpen(toDoc(text).content)),
    handlePaste: (view, e) => {
      const text = e.clipboardData?.getData('text/plain').trim() ?? ''
      const files = filesOf(e.clipboardData)
      // Text copied from a word processor comes with a picture of itself.
      if (files.length && !text) {
        form.addFiles?.(files)
        return true
      }
      const { from, to, empty, $from } = view.state.selection
      if (empty || !/^https?:\/\/\S+$/.test(text) || !$from.sameParent(view.state.selection.$to) || $from.parent.type.spec.code) return false
      view.dispatch(view.state.tr.addMark(from, to, m.link!.create({ href: text })))
      return true
    },
    handleDrop: (_view, e) => {
      const files = filesOf(e.dataTransfer)
      if (!files.length) return false
      e.preventDefault()
      form.addFiles?.(files)
      return true
    },
  })
  written = toMarkdown(view.state.doc)

  function save() {
    const text = toMarkdown(view.state.doc)
    // Opening a post must not count as changing it.
    if (text === written) return
    written = body.value = text
    body.dispatchEvent(new Event('input', { bubbles: true }))
  }
  function draw() {
    for (const { tool, button } of buttons) {
      if (tool.on) button.setAttribute('aria-pressed', String(tool.on(view.state)))
      else if (tool.run !== pickImage && tool.run !== pickFile) button.disabled = !tool.run(view.state)
    }
    drawExtra()
    suggest()
  }

  const say = (text: string) => (form.querySelector('[data-status]')!.textContent = text)
  const show = (plain: boolean) => {
    if (!plain) view.updateState(fresh(body.value))
    written = toMarkdown(view.state.doc)
    box.hidden = plain
    body.hidden = !plain
    // A field nobody sees can't tell that it is empty, so the form does.
    body.required = plain
    form.classList.toggle('is-visual', !plain)
    swap.textContent = t(plain ? 'Use the visual editor' : 'Write Markdown')
    form.visual = plain ? undefined : {
      insert(markdown, atEnd) {
        view.dispatch(putBlocks(view.state, toDoc(markdown).content, atEnd).tr.scrollIntoView())
        if (atEnd) view.focus()
      },
    }
    if (!plain) draw()
  }
  swap.addEventListener('click', () => {
    remembered.plain = !box.hidden
    show(!box.hidden)
    if (box.hidden) body.focus()
    else view.focus()
  })
  label.addEventListener('click', () => !box.hidden && view.focus())
  form.addEventListener('submit', (e) => {
    const { submitter } = e as SubmitEvent
    if (box.hidden || body.value.trim() || submitter?.getAttribute('name')) return
    e.preventDefault()
    say(t('There is no text yet.'))
    view.focus()
  })
  body.before(box)
  label.after(swap)
  show(remembered.plain)
}

for (const form of document.querySelectorAll<WriteForm>('form.write')) start(form)
