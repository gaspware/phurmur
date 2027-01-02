import type { Child } from 'hono/jsx'
import { t } from '../core/i18n.ts'
import type { C, Web } from '../web/context.tsx'
import type { Section, Topic } from '../forum/queries.ts'
import { everyBlock, type Block, type Layout, type PageKind } from './layout.ts'
import { readData, readVariants } from './types.ts'

/** Which layout a page uses, and what it is about. Pages without one only get the header and footer. */
export type View = { page: PageKind | 'own' | null; topic?: Topic | null; section?: Section | null; layout?: Layout
  /** The page of an extension that the admin can arrange: <extension>:<id>. */
  of?: string
  /** One of the admin pages, which look the same in every theme. */
  admin?: boolean
  /** The address of a feed with what this page lists. */
  feed?: string
  /** What search engines and the previews other sites make of a link get to know about the page. */
  meta?: { /** The one address of the page, without the origin. */ path: string; description?: string; image?: string | null; article?: boolean; /** As JSON-LD, one script for each. */ data?: object[]
    /** True for pages with too little on them to find. */ unlisted?: boolean; /** The address of the same as plain text. */ text?: string } }

/** Shows the blocks of one area. A block that fails is logged and left out. */
export async function renderArea(web: Web, c: C, view: View, layout: Layout, area: string): Promise<Child[]> {
  const { forum } = web
  const { user } = c.var.who
  const editing = !!c.get('draft')
  const query = Object.fromEntries(Object.entries(c.req.query()).filter((e): e is [string, string] => e[1] !== undefined))
  /** With their data complete, as they will be shown. */
  const blocksOf = (extension: string) => [...everyBlock(layout)].flatMap((b) => {
    const other = forum.ext.blocks.get(b.type)
    return other?.extension === extension ? [{ slug: other.def.slug, data: readData(other.def.schema?.fields ?? [], b.data) }] : []
  })

  const one = async (block: Block, path: string): Promise<Child> => {
    if (block.show !== 'all' && !editing && (block.show === 'members') !== !!user) return null
    if (block.show !== 'all' && editing && c.get('asGuest') && block.show === 'members') return null
    const core = forum.blocks.core(block.type)
    const other = core ? undefined : forum.ext.blocks.get(block.type)
    const def = core ?? other?.def
    // From an extension that is off, or a theme made for one that isn't here.
    if (!def) return editing ? <div class="block-note" data-block={path}>{t('“{block}” needs an extension that isn’t on.', { block: block.type })}</div> : null
    const schema = def.schema ?? {}
    const variants = readVariants(forum.blocks.variants(block.type), block.variants)
    let piece: Child
    try {
      const data = readData(schema.fields ?? [], block.data)
      const slots = Object.fromEntries(await Promise.all((schema.slots ?? []).map(async (name) => [name, await list(block.slots[name] ?? [], `${path}/${name}`)] as const)))
      const context = {
        ...web.slotContext(c, view.topic ?? null)(other?.extension ?? ''), page: view.of ?? view.page ?? 'other', section: view.section ?? null, slots, query, blocks: other ? blocksOf(other.extension) : [],
      }
      piece = (core ? await core.render(data, { ...context, c, variants }) : await other!.render(data, context as any)) as Child
    } catch (err) {
      forum.report(other ? `extension ${other.extension}` : `block ${block.type}`, err)
    }
    if (piece === null || piece === undefined || piece === false || piece === '') {
      return editing ? <div class="block-note" data-block={path}>{t('{block}: nothing to show here right now.', { block: def.name })}</div> : null
    }
    const names = ['block', `b-${block.type}`, ...Object.entries(variants).map(([k, v]) => `v-${k}-${v}`)]
    return <div class={names.join(' ')} data-block={editing ? path : undefined}>{piece}</div>
  }
  const list = async (blocks: Block[], path: string) =>
    (await Promise.all(blocks.map((b, i) => one(b, `${path}/${i}`)))).filter((x) => x !== null)

  return list(layout[area] ?? [], area)
}
