import { baseKeymap, chainCommands, createParagraphNear, exitCode, lift, setBlockType, splitBlock, toggleMark, wrapIn } from 'prosemirror-commands'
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
import { boxes } from '../core/boxes.ts'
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
const newTable = () => {
  const row = (type: NodeType) => n.table_row!.create(null, [cell(type), cell(type)])
  return n.table!.create(null, [row(n.table_header!), row(n.table_cell!), row(n.table_cell!)])
}
const addTable: Command = (state, dispatch) => {
  if (isInTable(state)) return false
  const table = newTable()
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
  const last = depth ? (table ? null : $at.parent) : state.doc.lastChild
  if (empty(last)) from = to - last!.nodeSize
  tr.replaceWith(from, to, content)
  const end = from + content.size
  // Pictures follow each other there, and the last one is chosen so that it can get a text.
  if (pictureBoxes.includes(tr.doc.resolve(from).parent.type)) {
    const last = tr.doc.resolve(end).nodeBefore
    const picture = last && last.type === n.paragraph && last.childCount === 1 && last.firstChild!.type === n.image
    return { tr: tr.setSelection(picture ? NodeSelection.create(tr.doc, end - 2) : Selection.near(tr.doc.resolve(end), -1)), at: from }
  }
  if (tr.doc.resolve(end).nodeAfter?.type !== n.paragraph) tr.insert(end, n.paragraph!.create())
  tr.setSelection(TextSelection.near(tr.doc.resolve(end + 1)))
  return { tr, at: from }
}

// Whole blocks, which can be added, moved, copied and removed

const pictureBoxes = [n.gallery!, n.wide!]
const boxTypes = boxes.map((kind) => n[kind]!)
const holders = [n.doc!, n.note!, n.gallery!, n.wide!, n.column!, n.hidden_block!]
type Found = { pos: number; node: Node }
const empty = (node: Node | null | undefined): boolean => !!node && node.type === n.paragraph && !node.childCount

/** The innermost block around a place, where a list, table or quote is one block. */
function blockAt(doc: Node, pos: number): Found | null {
  const $at = doc.resolve(pos)
  for (let d = $at.depth; d > 0; d--) if (holders.includes($at.node(d - 1).type)) return { pos: $at.before(d), node: $at.node(d) }
  const node = $at.nodeAfter ?? $at.nodeBefore
  return node?.isBlock && node.type !== n.column ? { pos: $at.nodeAfter ? pos : pos - node.nodeSize, node } : null
}
/** The block that is chosen, or that the cursor is in. */
const current = ({ selection, doc }: EditorState): Found | null =>
  (selection instanceof NodeSelection && selection.node.isBlock ? { pos: selection.from, node: selection.node } : blockAt(doc, selection.from))
/** The box a block is in, if any. */
function boxAround(doc: Node, pos: number): Found | null {
  const $at = doc.resolve(pos)
  for (let d = $at.depth; d > 0; d--) if ([...boxTypes, n.hidden_block].includes($at.node(d).type)) return { pos: $at.before(d), node: $at.node(d) }
  return null
}
/** Takes a block away, with its box when it was the only thing in it. */
function takeOut(tr: Transaction, { pos, node }: Found) {
  const $at = tr.doc.resolve(pos)
  if ($at.parent.childCount > 1) return tr.delete(pos, pos + node.nodeSize)
  if (!$at.depth || $at.parent.type === n.column) return tr.replaceWith(pos, pos + node.nodeSize, n.paragraph!.create())
  return takeOut(tr, { pos: $at.before(), node: $at.parent })
}
/** Past the block before or after it, and out of a box at its edge. */
const moveBlock = (way: -1 | 1): Command => (state, dispatch) => {
  const block = current(state)
  if (!block) return false
  const { pos, node } = block
  const $at = state.doc.resolve(pos)
  const other = $at.parent.maybeChild($at.index() + way)
  let to: number
  if (other) {
    // The last line stays last.
    if (!$at.depth && way > 0 && empty(other) && $at.index() + 2 === $at.parent.childCount) return false
    to = way < 0 ? pos - other.nodeSize : pos + node.nodeSize + other.nodeSize
  } else if (!$at.depth) return false
  else {
    to = way < 0 ? $at.before() : $at.after()
    // Into the next column, or out of them.
    if ($at.parent.type === n.column) to += way
  }
  if (!dispatch) return true
  const { selection } = state
  const inside = selection.from - pos
  const tr = takeOut(state.tr, block)
  const at = tr.mapping.map(to, way < 0 ? -1 : 1)
  tr.insert(at, node)
  tr.setSelection(selection instanceof NodeSelection && selection.node === node ? NodeSelection.create(tr.doc, at) : Selection.near(tr.doc.resolve(Math.min(at + inside, tr.doc.content.size))))
  dispatch(tr.scrollIntoView())
  return true
}
const copyBlock: Command = (state, dispatch) => {
  const block = current(state)
  if (!block || empty(block.node)) return false
  const at = block.pos + block.node.nodeSize
  const tr = state.tr.insert(at, block.node)
  dispatch?.(tr.setSelection(NodeSelection.isSelectable(block.node) ? NodeSelection.create(tr.doc, at) : Selection.near(tr.doc.resolve(at + 1))).scrollIntoView())
  return true
}
const removeBlock: Command = (state, dispatch) => {
  const block = current(state)
  if (!block || (empty(block.node) && state.doc.childCount === 1)) return false
  const tr = takeOut(state.tr, block)
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(Math.min(block.pos, tr.doc.content.size)))).scrollIntoView())
  return true
}
const chooseBox: Command = (state, dispatch) => {
  const block = current(state)
  const box = block && boxAround(state.doc, block.pos)
  if (!box) return false
  dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, box.pos)))
  return true
}
/** Instead of an empty line, or below the block the cursor is in. */
const addBlock = (make: () => Node): Command => (state, dispatch) => {
  const block = current(state)
  if (!block) return false
  const at = empty(block.node) ? block.pos : block.pos + block.node.nodeSize
  const node = make()
  if (!dispatch) return true
  const tr = state.tr.replaceWith(at, block.pos + block.node.nodeSize, node)
  const after = at + node.nodeSize
  if (node.isLeaf && !tr.doc.resolve(after).nodeAfter) tr.insert(after, n.paragraph!.create())
  dispatch(tr.setSelection(Selection.near(tr.doc.resolve(node.isLeaf ? after : at + 1))).scrollIntoView())
  return true
}
/** Enter on an empty line in a column makes another line, and on the last one goes on below the columns. */
const leaveColumn: Command = (state, dispatch) => {
  const { $from, empty: cursor } = state.selection
  if (!cursor || !empty($from.parent) || $from.node(-1)?.type !== n.column) return false
  if ($from.index(-1) < $from.node(-1).childCount - 1 || $from.node(-1).childCount === 1) return splitBlock(state, dispatch)
  const tr = state.tr.delete($from.before(), $from.after())
  const at = tr.mapping.map($from.after(-2))
  tr.insert(at, n.paragraph!.create())
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(at + 1))).scrollIntoView())
  return true
}
const changeColumns = (way: -1 | 1): Command => (state, dispatch) => {
  const depth = within(state, n.column!)
  if (!depth) return false
  const { $from } = state.selection
  const columns = $from.node(depth - 1)
  if (way > 0) {
    if (columns.childCount > 3) return false
    const at = $from.after(depth)
    const tr = state.tr.insert(at, n.column!.createAndFill()!)
    dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(at + 1))))
    return true
  }
  // The last but one leaves what is in the other, without columns.
  const tr = columns.childCount > 2 ? state.tr.delete($from.before(depth), $from.after(depth))
    : state.tr.replaceWith($from.before(depth - 1), $from.after(depth - 1), columns.child(1 - $from.index(depth - 1)).content)
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve($from.before(depth - 1) + 1))))
  return true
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
  text: 'M3 18 8 6l5 12M5 14h6M15.500 18v-5a2.500 2.500 0 0 1 5 0v5M15.500 15h5',
  down: 'm7 10 5 5 5-5',
  more: 'M12 5v14M5 12h14',
  check: 'm5 12 5 5 9-10',
  markdown: 'M3 6h18v12H3zM6.500 15V9.500L9 12l2.500-2.500V15M16.500 9v6m-2.200-2.200 2.200 2.200 2.200-2.200',
  up: 'M12 19V5M6 11l6-6 6 6',
  below: 'M12 5v14M6 13l6 6 6-6',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  remove: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.500 11v5M13.500 11v5',
  box: 'M4 4h16v16H4zM8 9h8M8 13h5',
  columns: 'M4 5h16v14H4zM12 5v14',
  gallery: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  wide: 'M3 7h18v10H3zM8 12H6m10 0h2',
  line: 'M4 12h16',
  grip: 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01',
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
type Tool = {
  label: string; face: () => globalThis.Node; run: Command; on?: (state: EditorState) => boolean; keys?: string
  /** Where it is: always in the bar, in the bar when there is room and otherwise in the menu, or always in the menu. */
  at: 'bar' | 'wide' | 'menu'
}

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
  const toPlain: Command = () => {
    change(true)
    return true
  }
  /** These take the focus somewhere else themselves. */
  const leaves = [openLink, pickImage, pickFile, toPlain]
  const line = (name: string) => () => icon(name)
  const styles: Omit<Tool, 'at'>[] = [
    { label: 'Text', face: () => h('span', {}, t('Text')), run: setBlockType(n.paragraph!), on: isBlock(n.paragraph!) },
    { label: 'Heading', face: () => h('span', { class: 'as-heading' }, t('Heading')), run: setBlockType(n.heading!, { level: 1 }), on: isBlock(n.heading!, { level: 1 }) },
    { label: 'Small heading', face: () => h('span', { class: 'as-small-heading' }, t('Small heading')), run: setBlockType(n.heading!, { level: 2 }), on: (s) => isBlock(n.heading!)(s) && !isBlock(n.heading!, { level: 1 })(s) },
    { label: 'Code block', face: () => h('code', {}, t('Code block')), run: setBlockType(n.code_block!), on: isBlock(n.code_block!) },
  ]
  const tools: Tool[][] = [
    [
      { label: 'Bold', face: () => small('B', 'b'), run: toggleMark(m.strong!), on: (s) => markOn(s, m.strong!), keys: 'B', at: 'bar' },
      { label: 'Italic', face: () => small('I', 'i'), run: toggleMark(m.em!), on: (s) => markOn(s, m.em!), keys: 'I', at: 'bar' },
      { label: 'Strikethrough', face: () => small('S', 's'), run: toggleMark(m.strike!), on: (s) => markOn(s, m.strike!), at: 'wide' },
      { label: 'Code', face: line('code'), run: toggleMark(m.code!), on: (s) => markOn(s, m.code!), keys: 'E', at: 'wide' },
      { label: 'Link', face: line('link'), run: openLink, on: (s) => markOn(s, m.link!), keys: 'K', at: 'bar' },
    ],
    [
      { label: 'Bulleted list', face: line('bullets'), run: toggleList(n.bullet_list!), on: inside(n.bullet_list!), at: 'bar' },
      { label: 'Numbered list', face: line('numbers'), run: toggleList(n.ordered_list!), on: inside(n.ordered_list!), at: 'wide' },
      { label: 'Quote', face: line('quote'), run: toggleWrap(n.blockquote!), on: inside(n.blockquote!), at: 'bar' },
    ],
    [
      ...(form.dataset.images ? [{ label: 'Image', face: line('image'), run: pickImage, at: 'bar' } as const] : []),
      ...(form.dataset.files ? [{ label: 'File', face: line('file'), run: pickFile, at: 'menu' } as const] : []),
      { label: 'Table', face: line('table'), run: addTable, at: 'menu' },
      { label: 'Hidden text', face: line('hide'), run: toggleSpoiler, on: (s) => markOn(s, m.spoiler!) || within(s, n.hidden_block!) > 0, at: 'menu' },
    ],
    [
      { label: 'Undo', face: line('undo'), run: undo, keys: 'Z', at: 'wide' },
      { label: 'Redo', face: line('redo'), run: redo, at: 'wide' },
    ],
    [{ label: 'Write Markdown', face: line('markdown'), run: toPlain, at: 'menu' }],
  ]

  const bar = h('div', { class: 'editor-bar', role: 'toolbar', 'aria-label': t('Text tools'), 'aria-controls': 'visual' })
  // Shown while the cursor is in a table, a link is written, or a picture is chosen.
  const extra = h('div', { class: 'editor-extra', hidden: '' })
  const suggestions = h('ul', { class: 'suggestions', role: 'listbox', id: 'suggestions', 'aria-label': t('Members'), hidden: '' })
  const place = h('div', { class: 'body' })
  const box = h('div', { class: 'editor-box' }, bar, extra, place, suggestions)
  const swap = h('button', { type: 'button' }, t('Use the visual editor'))
  const plainBar = h('div', { class: 'editor-bar plain-bar' }, swap)

  /** A click must not take the cursor out of the text. */
  const press = (button: HTMLElement, run: () => void) => {
    button.addEventListener('mousedown', (e) => e.preventDefault())
    button.addEventListener('click', run)
  }
  const buttons: { tool: Omit<Tool, 'at'>; button: HTMLButtonElement }[] = []
  const use = (tool: Omit<Tool, 'at'>) => {
    tool.run(view.state, view.dispatch, view)
    if (!leaves.includes(tool.run)) view.focus()
  }

  /** The menu that is open. */
  let opened: { button: HTMLButtonElement; list: HTMLElement } | null = null
  const closeMenu = (back = false) => {
    if (!opened) return
    opened.list.hidden = true
    opened.button.setAttribute('aria-expanded', 'false')
    if (back) opened.button.focus()
    opened = null
  }
  const menu = (name: string, face: globalThis.Node[], items: HTMLElement[], right = false) => {
    const button = h('button', { type: 'button', title: t(name), 'aria-label': t(name), 'aria-haspopup': 'menu', 'aria-expanded': 'false', tabindex: '-1' }, ...face)
    const list = h('div', { class: right ? 'editor-menu right' : 'editor-menu', role: 'menu', 'aria-label': t(name), hidden: '' }, ...items)
    const open = () => {
      closeMenu()
      closeNames()
      opened = { button, list }
      list.hidden = false
      button.setAttribute('aria-expanded', 'true')
      list.scrollIntoView({ block: 'nearest' })
    }
    // detail is 0 when it was a key, and then the focus goes along.
    press(button, () => (opened?.button === button ? closeMenu() : open()))
    button.addEventListener('click', (e) => e.detail === 0 && opened && shownIn(list)[0]?.focus())
    list.addEventListener('keydown', (e) => {
      const all = shownIn(list)
      const at = all.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'Escape') closeMenu(true)
      else if (e.key === 'Tab') return closeMenu()
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]!.focus()
      else return
      e.preventDefault()
      e.stopPropagation()
    })
    return { button, holder: h('div', { class: 'holder' }, button, list) }
  }
  const shownIn = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('button')].filter((x) => x.offsetParent && !x.disabled)
  document.addEventListener('mousedown', (e) => opened && !opened.button.parentElement!.contains(e.target as globalThis.Node) && closeMenu())

  const keysOf = (tool: { keys?: string }) => (tool.keys ? (mac ? '⌘' : 'Ctrl+') + tool.keys : '')
  const item = (tool: Omit<Tool, 'at'>, face: (globalThis.Node | string)[], role: string, kind = '') => {
    const button = h('button', { type: 'button', role, tabindex: '-1', class: kind }, ...face)
    press(button, () => {
      closeMenu()
      use(tool)
    })
    buttons.push({ tool, button })
    return button
  }
  const styleName = h('span', { class: 'style-name' })
  const styleMenu = menu('Text style', [icon('text'), styleName, icon('down')], styles.map((x) => item(x, [x.face(), icon('check')], 'menuitemradio')))
  bar.append(styleMenu.holder)
  const rest: HTMLElement[] = []
  for (const group of tools) {
    const part = h('div')
    for (const tool of group) {
      if (tool.at !== 'menu') {
        const keys = keysOf(tool)
        const button = h('button', { type: 'button', title: t(tool.label) + (keys && ` (${keys})`), 'aria-label': t(tool.label), tabindex: '-1', class: tool.at }, tool.face())
        press(button, () => {
          closeMenu()
          use(tool)
        })
        buttons.push({ tool, button })
        part.append(button)
      }
      if (tool.at !== 'bar') rest.push(item(tool, [h('span', { class: 'sign' }, tool.face()), t(tool.label)], tool.on ? 'menuitemcheckbox' : 'menuitem', tool.at === 'wide' ? 'narrow' : ''))
    }
    if (part.childElementCount) bar.append(part)
  }
  const moreMenu = menu('More', [icon('more')], rest, true)
  bar.lastElementChild!.before(moreMenu.holder)
  styleMenu.button.tabIndex = 0
  // One stop for Tab, and arrows between the buttons, as toolbars work elsewhere.
  bar.addEventListener('keydown', (e) => {
    const all = shownIn(bar).filter((x) => !x.closest('.editor-menu'))
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key]
    if (at < 0 || to === undefined) return
    e.preventDefault()
    const next = all[(to + all.length) % all.length]!
    for (const x of all) x.tabIndex = x === next ? 0 : -1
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
    const titled = (type: NodeType) => {
      const block = current(state)
      const depth = within(state, type)
      return block?.node.type === type ? block.pos : depth ? selection.$from.before(depth) : -1
    }
    const [hidden, note] = [titled(n.hidden_block!), titled(n.note!)]
    const now = image ? `image ${image.from}` : isInTable(state) ? 'table' : Math.max(hidden, note) >= 0 ? `title ${Math.max(hidden, note)}` : within(state, n.column!) ? 'columns' : ''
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
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        view.focus()
      })
      const caption = h('input', { type: 'text', maxlength: '200', placeholder: t('Text below the picture'), 'aria-label': t('Text below the picture') })
      caption.value = image.node.attrs.title ?? ''
      for (const [field, name] of [[input, 'alt'], [caption, 'title']] as const) field.addEventListener('input', () => {
        const { tr, doc } = view.state
        tr.setNodeMarkup(image.from, undefined, { ...doc.nodeAt(image.from)!.attrs, [name]: field.value.replace(/[[\]\\]/g, '').trim() || null })
        view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, image.from)))
      })
      caption.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        view.focus()
      })
      extra.append(input, caption)
      add('Remove picture', (s, d) => {
        d?.(s.tr.deleteSelection())
        return true
      })
    } else if (now.startsWith('title')) {
      const at = Number(now.split(' ')[1])
      const words = note > hidden ? t('Title of the note') : t('What is hidden here? Everyone sees this.')
      const input = h('input', { type: 'text', maxlength: '100', placeholder: words, 'aria-label': words })
      input.value = state.doc.nodeAt(at)!.attrs.title
      input.addEventListener('input', () => {
        const chosen = view.state.selection instanceof NodeSelection
        const tr = view.state.tr.setNodeMarkup(at, undefined, { title: input.value.trim() })
        view.dispatch(chosen ? tr.setSelection(NodeSelection.create(tr.doc, tr.selection.from)) : tr)
      })
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        view.focus()
      })
      extra.append(input)
    } else if (now === 'columns') {
      add('Add column', changeColumns(1))
      add('Remove column', changeColumns(-1))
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

  // Building with blocks, for forms that ask for it

  const pick = (then: Command): Command => (state, dispatch, view) => then(state, dispatch, view) && (!dispatch || !view || pickImage(view.state))
  const text = (type: NodeType, attrs: object | null = null) => () => type.create(attrs)
  const blank = () => n.paragraph!.create()
  const additions: Omit<Tool, 'at'>[] = [
    { label: 'Text', face: line('text'), run: addBlock(blank) },
    { label: 'Heading', face: () => h('b', {}, 'H'), run: addBlock(text(n.heading!, { level: 1 })) },
    { label: 'Small heading', face: () => h('b', { class: 'small' }, 'h'), run: addBlock(text(n.heading!, { level: 2 })) },
    ...(form.dataset.images ? [
      { label: 'Image', face: line('image'), run: pick(addBlock(blank)) },
      { label: 'Wide image', face: line('wide'), run: pick(addBlock(() => n.wide!.create(null, blank()))) },
      { label: 'Images side by side', face: line('gallery'), run: pick(addBlock(() => n.gallery!.create(null, blank()))) },
    ] : []),
    { label: 'Columns', face: line('columns'), run: addBlock(() => n.columns!.create(null, [n.column!.create(null, blank()), n.column!.create(null, blank())])) },
    { label: 'Note', face: line('box'), run: addBlock(() => n.note!.create(null, blank())) },
    { label: 'Bulleted list', face: line('bullets'), run: addBlock(() => n.bullet_list!.create(null, n.list_item!.create(null, blank()))) },
    { label: 'Quote', face: line('quote'), run: addBlock(() => n.blockquote!.create(null, blank())) },
    { label: 'Table', face: line('table'), run: addBlock(newTable) },
    { label: 'Code block', face: line('block'), run: addBlock(text(n.code_block!)) },
    { label: 'Hidden text', face: line('hide'), run: addBlock(() => n.hidden_block!.create(null, blank())) },
    { label: 'Line', face: line('line'), run: addBlock(text(n.horizontal_rule!)) },
  ]
  const adding = form.dataset.blocks ? menu('Add block', [icon('more'), h('span', {}, t('Add block'))], additions.map((x) => item(x, [h('span', { class: 'sign' }, x.face()), t(x.label)], 'menuitem'))) : null
  /** Opens the menu from the text. Escape goes back there. */
  const openAdding = () => {
    if (opened?.button !== adding!.button) adding!.button.click()
    shownIn(opened!.list)[0]?.focus()
  }
  adding?.holder.addEventListener('keydown', (e) => {
    // Pressed twice it is what someone wanted to write.
    if (!opened || (e.key !== 'Escape' && e.key !== '/')) return
    e.preventDefault()
    e.stopPropagation()
    closeMenu()
    view.focus()
    if (e.key === '/') view.dispatch(view.state.tr.insertText('/'))
  }, true)
  const slash = (e: KeyboardEvent) => {
    const { $from, empty: cursor } = view.state.selection
    if (!adding || e.key !== '/' || !cursor || !empty($from.parent)) return false
    openAdding()
    return true
  }
  /** At the left of the block under the mouse: a button to add one below it, and a handle to drag it. */
  let over: Found | null = null
  const plus = h('button', { type: 'button', tabindex: '-1', title: t('Add block') }, icon('more'))
  const grip = h('div', { draggable: 'true', title: t('Drag to move, or click to choose the block') }, icon('grip'))
  const handle = h('div', { class: 'block-handle', 'aria-hidden': 'true', hidden: '' }, plus, grip)
  if (adding) {
    const way = (label: string, name: string, run: Command, keys = '') => {
      const button = h('button', { type: 'button', title: t(label) + (keys && ` (${keys})`), 'aria-label': t(label) }, icon(name))
      const tool = { label, face: line(name), run }
      press(button, () => use(tool))
      buttons.push({ tool, button })
      return button
    }
    const keys = mac ? '⌥⇧' : 'Alt+Shift+'
    box.classList.add('has-blocks')
    box.append(h('div', { class: 'editor-bar block-bar', role: 'toolbar', 'aria-label': t('Blocks') }, adding.holder, h('div', {},
      way('Move up', 'up', moveBlock(-1), `${keys}↑`), way('Move down', 'below', moveBlock(1), `${keys}↓`), way('Copy', 'copy', copyBlock),
      way('Choose what is around it', 'box', chooseBox), way('Remove', 'remove', removeBlock))), handle)
    adding.button.tabIndex = 0
    place.addEventListener('mousemove', (e) => {
      const at = view.posAtCoords({ left: e.clientX, top: e.clientY })
      if (!at || e.buttons) return
      const { doc } = view.state
      const on = at.inside >= 0 ? doc.nodeAt(at.inside) : null
      const found = on && boxTypes.includes(on.type) ? { pos: at.inside, node: on } : blockAt(doc, at.pos)
      const dom = found && view.nodeDOM(found.pos)
      if (!(dom instanceof HTMLElement)) return
      const [edge, text] = [dom.getBoundingClientRect(), view.dom.getBoundingClientRect()]
      // On the way to the handle it stays with the block it was at.
      if (!handle.hidden && e.clientX < text.left + 52 && over && view.nodeDOM(over.pos) instanceof HTMLElement) {
        const last = (view.nodeDOM(over.pos) as HTMLElement).getBoundingClientRect()
        if (e.clientY >= last.top && e.clientY <= last.bottom) return
      }
      over = found
      handle.hidden = false
      handle.style.top = `${edge.top - box.getBoundingClientRect().top}px`
    })
    box.addEventListener('mouseleave', () => (handle.hidden = true))
    const choose = () => {
      const node = over && view.state.doc.nodeAt(over.pos)
      if (!node || !NodeSelection.isSelectable(node)) return false
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, over!.pos)))
      view.focus()
      return true
    }
    press(plus, () => choose() && openAdding())
    grip.addEventListener('click', choose)
    grip.addEventListener('dragstart', (e) => {
      if (!choose() || !e.dataTransfer) return e.preventDefault()
      const slice = view.state.selection.content()
      const { dom, text } = view.serializeForClipboard(slice)
      e.dataTransfer.clearData()
      e.dataTransfer.setData('text/html', dom.innerHTML)
      e.dataTransfer.setData('text/plain', text)
      e.dataTransfer.effectAllowed = 'copyMove'
      const block = view.nodeDOM(over!.pos)
      if (block instanceof HTMLElement) e.dataTransfer.setDragImage(block, 0, 0)
      view.dragging = { slice, move: true }
    })
    grip.addEventListener('dragend', () => (view.dragging = null))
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
      ...(form.dataset.blocks ? { 'Alt-Shift-ArrowUp': moveBlock(-1), 'Alt-Shift-ArrowDown': moveBlock(1) } : {}),
      Enter: chainCommands(nextRow, leaveCode, leaveColumn, splitListItem(n.list_item!)),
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
    handleKeyDown: (_view, e) => nameKeys(e) || slash(e),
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
      if (tool.on) button.setAttribute(button.getAttribute('role') ? 'aria-checked' : 'aria-pressed', String(tool.on(view.state)))
      else if (!leaves.includes(tool.run)) button.disabled = !tool.run(view.state)
    }
    const style = t(styles.find((x) => x.on!(view.state))?.label ?? 'Text')
    styleName.textContent = style
    styleMenu.button.setAttribute('aria-label', `${t('Text style')}: ${style}`)
    drawExtra()
    suggest()
  }

  const say = (text: string) => (form.querySelector('[data-status]')!.textContent = text)
  const show = (plain: boolean) => {
    if (!plain) view.updateState(fresh(body.value))
    written = toMarkdown(view.state.doc)
    box.hidden = plain
    plainBar.hidden = !plain
    body.hidden = !plain
    // A field nobody sees can't tell that it is empty, so the form does.
    body.required = plain
    form.classList.toggle('is-visual', !plain)
    form.visual = plain ? undefined : {
      insert(markdown, atEnd) {
        view.dispatch(putBlocks(view.state, toDoc(markdown).content, atEnd).tr.scrollIntoView())
        if (atEnd) view.focus()
      },
    }
    if (!plain) draw()
  }
  function change(plain: boolean) {
    remembered.plain = plain
    show(plain)
    if (plain) body.focus()
    else view.focus()
  }
  swap.addEventListener('click', () => change(false))
  label.addEventListener('click', () => !box.hidden && view.focus())
  form.addEventListener('submit', (e) => {
    const { submitter } = e as SubmitEvent
    if (box.hidden || body.value.trim() || submitter?.getAttribute('name')) return
    e.preventDefault()
    say(t('There is no text yet.'))
    view.focus()
  })
  const composer = body.parentElement!
  body.before(plainBar, box)
  // A click anywhere in the empty part of the box starts writing.
  place.addEventListener('mousedown', (e) => {
    if (e.target !== place) return
    e.preventDefault()
    view.focus()
  })
  const main = form.querySelector<HTMLButtonElement>('button:not([name], [type=button])')
  if (main) main.title = mac ? '⌘ Enter' : 'Ctrl+Enter'

  // Shows where files can be dropped while they are held over the box.
  if (form.dataset.images || form.dataset.files) {
    composer.dataset.drop = t('Drop the files here')
    let over: ReturnType<typeof setTimeout>
    const stop = () => composer.classList.remove('dropping')
    composer.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      composer.classList.add('dropping')
      clearTimeout(over)
      over = setTimeout(stop, 200)
    })
    composer.addEventListener('drop', (e) => {
      stop()
      // Next to the text, such as on the buttons, the browser would open the file instead.
      if (e.defaultPrevented) return
      e.preventDefault()
      form.addFiles?.(filesOf(e.dataTransfer))
    })
  }
  show(remembered.plain)
}

for (const form of document.querySelectorAll<WriteForm>('form.write')) start(form)
