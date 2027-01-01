import type { Forum } from '../core/forum.ts'
import { language, t } from '../core/i18n.ts'
import { coreBlocks, type CoreBlock } from './core.tsx'
import { joinVariants, readData, readVariants, type BlockInfo, type Variant } from './types.ts'
import type { Block, Layout } from './layout.ts'

/** The blocks to choose from: Phurmur's own and those of the extensions that are on. */
export class BlockTypes {
  /** By language, because their names and the texts they start with are translated. */
  #made = new Map<string, Map<string, CoreBlock>>()
  constructor(private forum: Forum) {}
  get #core() {
    const code = language()
    if (!this.#made.has(code)) this.#made.set(code, new Map(coreBlocks(this.forum).map((b) => [b.slug, b])))
    return this.#made.get(code)!
  }

  core = (type: string) => this.#core.get(type)
  get = (type: string): BlockInfo | undefined => this.#core.get(type) ?? this.forum.ext.blocks.get(type)?.def
  variants = (type: string): Variant[] => joinVariants(this.get(type)?.schema?.variants, this.forum.themes.variants(type))

  /** Everything the editor needs to know, by block type. */
  describe = () => Object.fromEntries([
    ...[...this.#core.values()].map((b) => [b.slug, b] as const),
    ...[...this.forum.ext.blocks].map(([type, { def }]) => [type, { ...def, category: def.category ?? t('Extensions') }] as const),
  ].map(([type, b]) => [type, {
    name: b.name, category: b.category, description: b.description ?? '',
    fields: b.schema?.fields ?? [], slots: b.schema?.slots ?? [], variants: this.variants(type),
  }]))

  /** Cleans the fields of the blocks it knows. The rest is kept for when their extension is back. */
  clean = (layout: Layout): Layout => Object.fromEntries(Object.entries(layout).map(([area, list]) => [area, list.map((b): Block => {
    const def = this.get(b.type)
    return def ? {
      ...b, data: readData(def.schema?.fields ?? [], b.data), variants: readVariants(this.variants(b.type), b.variants),
      slots: Object.fromEntries(Object.entries(this.clean(b.slots)).filter(([name]) => def.schema?.slots?.includes(name))),
    } : b
  })]))
}
