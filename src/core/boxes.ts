import type MarkdownIt from 'markdown-it'

// Notes, galleries, wide parts and columns: between ::::note and ::::, with four colons or more. Also used by the
// visual editor. A box ends at a line with as many colons as it started with, so the outer one of two needs more.
// Hidden text has three colons, and can be in a box or around one.

export const boxes = ['note', 'gallery', 'wide', 'columns'] as const
const OPEN = /^(:{4,})(note|gallery|wide|columns)(?![^ \t])(.*)$/s

export function boxRules(md: InstanceType<typeof MarkdownIt>) {
  md.block.ruler.before('fence', 'box', (state, start, last, silent) => {
    const line = (n: number) => state.src.slice(state.bMarks[n]! + state.tShift[n]!, state.eMarks[n])
    if (state.sCount[start]! - state.blkIndent >= 4) return false
    const open = OPEN.exec(line(start))
    if (!open) return false
    if (silent) return true
    const [, colons, kind, title] = open as unknown as [string, string, string, string]
    /** Where each part ends. Only columns have more than one. */
    const ends: number[] = []
    let end = start + 1
    for (; end < last; end++) {
      if (!state.isEmpty(end) && state.sCount[end]! < state.blkIndent) break
      const text = line(end)
      if (!text.startsWith(colons)) continue
      const rest = text.slice(colons.length).trim()
      if (!rest) break
      if (kind === 'columns' && rest === 'next') ends.push(end)
    }
    const closed = end < last && line(end).trimEnd() === colons
    const { parentType, lineMax } = state
    const add = (type: string, tag: string, nesting: 1 | -1) => {
      const token = state.push(type, tag, nesting)
      token.block = true
      return token
    }
    const inside = (from: number, to: number) => {
      state.lineMax = to
      state.md.block.tokenize(state, from, to)
    }
    const token = add(`${kind}_open`, 'div', 1)
    token.map = [start, end]
    token.info = kind === 'note' ? title.trim() : ''
    if (kind === 'columns') {
      let from = start + 1
      for (const to of [...ends, end]) {
        add('column_open', 'div', 1)
        inside(from, to)
        add('column_close', 'div', -1)
        from = to + 1
      }
    } else inside(start + 1, end)
    state.parentType = parentType
    state.lineMax = lineMax
    add(`${kind}_close`, 'div', -1)
    state.line = closed ? end + 1 : end
    return true
  }, { alt: ['paragraph', 'blockquote', 'list'] })
}
