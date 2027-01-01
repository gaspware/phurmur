import type MarkdownIt from 'markdown-it'

// Hidden text: ||inside a line||, and blocks between :::spoiler and :::. Also used by the visual editor.

const OPEN = /^:::spoiler(?![^ \t])(.*)$/s
const CLOSE = /^:::[ \t]*$/
/** What ends a run of plain text. The same as in markdown-it, and | for spoilers. */
const SPECIAL = /[\n!#$%&*+\-:<=>@[\\\]^_`{|}~]/g

export function spoilers(md: InstanceType<typeof MarkdownIt>) {
  md.inline.ruler.at('text', (state, silent) => {
    SPECIAL.lastIndex = state.pos
    const end = Math.min(SPECIAL.exec(state.src)?.index ?? state.posMax, state.posMax)
    if (end === state.pos) return false
    if (!silent) state.pending += state.src.slice(state.pos, end)
    state.pos = end
    return true
  })
  md.inline.ruler.before('link', 'spoiler', (state, silent) => {
    const { src, pos, posMax } = state
    if (!src.startsWith('||', pos) || /[\s|]/.test(src[pos + 2] ?? ' ')) return false
    let end = pos + 2
    // Spaces inside the marks mean "or" in code, not hidden text.
    do end = src.indexOf('||', end + 1)
    while (end > 0 && end < posMax && /[\s\\]/.test(src[end - 1]!))
    if (end < 0 || end + 2 > posMax) return false
    if (!silent) {
      state.push('spoiler_open', 'span', 1)
      state.pos = pos + 2
      state.posMax = end
      state.md.inline.tokenize(state)
      state.push('spoiler_close', 'span', -1)
      state.posMax = posMax
    }
    state.pos = end + 2
    return true
  })
  md.block.ruler.before('fence', 'spoiler_block', (state, start, last, silent) => {
    const line = (n: number) => state.src.slice(state.bMarks[n]! + state.tShift[n]!, state.eMarks[n])
    if (state.sCount[start]! - state.blkIndent >= 4) return false
    const open = OPEN.exec(line(start))
    if (!open) return false
    if (silent) return true
    let end = start + 1
    // Without an end it goes on to the last line, so what should be hidden never shows.
    const outside = (n: number) => !state.isEmpty(n) && state.sCount[n]! < state.blkIndent
    while (end < last && !outside(end) && !CLOSE.test(line(end))) end++
    const token = state.push('spoiler_block_open', 'details', 1)
    token.block = true
    token.map = [start, end]
    token.info = open[1]!.trim()
    const { parentType, lineMax } = state
    state.lineMax = end
    state.md.block.tokenize(state, start + 1, end)
    state.parentType = parentType
    state.lineMax = lineMax
    state.push('spoiler_block_close', 'details', -1).block = true
    state.line = end < last && CLOSE.test(line(end)) ? end + 1 : end
    return true
  }, { alt: ['paragraph', 'blockquote', 'list'] })
}

/** For where hidden text would otherwise be read by accident: messages, excerpts and pictures in lists. */
export const withoutSpoilers = (source: string, instead: string) => source
  .replace(/(^|\n)([> \t]*):::spoiler[^]*?(\n[> \t]*:::[ \t]*(?=\n|$)|$)/g, `$1$2${instead}`)
  .split(/(\n\s*\n)/).map((part) => withoutInline(part, instead)).join('')

/** In one paragraph. When a mark has no end there, the later ones have none either, so each letter is read only once. */
function withoutInline(text: string, instead: string): string {
  // In a table each | has a \ before it.
  const open = /(?:\\?\|){2}(?=[^\s|\\])/g
  const close = /(?<=[^\s\\])(?:\\?\|){2}/g
  let kept = ''
  let at = 0
  for (;;) {
    open.lastIndex = at
    const start = open.exec(text)
    close.lastIndex = open.lastIndex + 1
    if (!start || !close.exec(text)) return kept + text.slice(at)
    kept += text.slice(at, start.index) + instead
    at = close.lastIndex
  }
}
