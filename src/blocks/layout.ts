import { t } from '../core/i18n.ts'

/** One block as it is stored in a layout. Its type decides what data means. */
export type Block = {
  type: string
  data: Record<string, unknown>
  variants: Record<string, string>
  show: 'all' | 'guests' | 'members'
  slots: Record<string, Block[]>
}
export type Layout = Record<string, Block[]>

/** The areas each page has for blocks. What the forum shows itself has a fixed place between them. */
export const areas = {
  site: ['top', 'header', 'announcement', 'footer', 'bottom'],
  home: ['above', 'left', 'main', 'side', 'below'],
  section: ['above', 'left', 'side', 'below'],
  topic: ['above', 'left', 'side', 'below'],
  profile: ['side'],
} as const satisfies Record<string, readonly string[]>
export type PageKind = keyof typeof areas
export const ownAreas = ['above', 'left', 'main', 'side', 'below'] as const

export const pageNames = (): Record<PageKind, string> => ({
  site: t('All pages'), home: t('Front page'), section: t('Section'), topic: t('Topic'), profile: t('Profile'),
})
export const areaNames = (): Record<string, string> => ({
  top: t('Above the header'), bottom: t('Below the footer'),
  header: t('Header'), announcement: t('Announcement bar'), footer: t('Footer'),
  above: t('Above'), main: t('Main'), left: t('Beside, on the left'), side: t('Beside'), below: t('Below'),
})

const MAX_BLOCKS = 300
const MAX_DEPTH = 5
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const key = /^[A-Za-z][A-Za-z0-9_-]{0,60}$/

/**
 * Checks the shape of a layout from the editor or a theme, and drops what doesn't belong.
 * Fields are checked when a block is shown, so a block whose extension is off keeps its data.
 */
export function readLayout(input: unknown, names: readonly string[]): Layout {
  let left = MAX_BLOCKS
  const list = (value: unknown, depth: number): Block[] => {
    if (value === undefined) return []
    if (!Array.isArray(value)) throw new Error(t('The layout is not valid.'))
    if (depth > MAX_DEPTH) throw new Error(t('Blocks can be at most {n} levels deep.', { n: MAX_DEPTH }))
    return value.map((b) => {
      if (!isObject(b) || typeof b.type !== 'string' || !key.test(b.type)) throw new Error(t('The layout is not valid.'))
      if (--left < 0) throw new Error(t('A page can have at most {n} blocks.', { n: MAX_BLOCKS }))
      const plain = (v: unknown) => Object.entries(isObject(v) ? v : {}).filter(([k]) => key.test(k))
      return {
        type: b.type,
        data: Object.fromEntries(plain(b.data).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))),
        variants: Object.fromEntries(plain(b.variants).filter((e): e is [string, string] => typeof e[1] === 'string')),
        show: b.show === 'guests' || b.show === 'members' ? b.show : 'all',
        slots: Object.fromEntries(plain(b.slots).map(([k, v]) => [k, list(v, depth + 1)])),
      }
    })
  }
  if (!isObject(input)) throw new Error(t('The layout is not valid.'))
  return Object.fromEntries(names.map((name) => [name, list(input[name], 1)]))
}

/** Every block in a layout, also those inside others. */
export function* everyBlock(layout: Layout): Generator<Block> {
  for (const blocks of Object.values(layout)) for (const block of blocks) {
    yield block
    yield* everyBlock(block.slots)
  }
}
