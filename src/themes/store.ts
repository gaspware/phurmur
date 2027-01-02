import { createHash, randomBytes } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { areas, everyBlock, type Layout, type PageKind } from '../blocks/layout.ts'
import type { Variant } from '../blocks/types.ts'
import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import { imageFile } from '../core/images.ts'
import { readZip, writeFiles } from '../core/zip.ts'
import type { FromMarketplace, Origin } from '../marketplace/marketplace.ts'
import { mustBe } from '../marketplace/listing.ts'
import { joinLooks, lookCss, type Look } from './look.ts'
import { parseTheme, THEME_FORMAT, type Theme } from './manifest.ts'

type Row = { id: string; folder: string | null; look: Partial<Look>; css: string; layouts: Partial<Record<string, Layout>> }
type Active = { theme: Theme; dir: string; base: string; row: Row }
/** Unsaved changes, shown only in the preview of the admin who is making them. */
export type Draft = { look?: Look; css?: string; layouts: Record<string, Layout> }

export const STARTER = 'starter'
const bundledDir = fileURLToPath(new URL('../../themes/', import.meta.url))
const allowed = /^(theme\.json|(LICEN[CS]E|README|CHANGELOG)(\.(md|txt))?|images\/[0-9a-f]{32}\.\w+|files\/.+\.(css|png|jpe?g|gif|webp|svg|woff2|md|txt))$/i
const stamp = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12)

/** The themes, and what the admin changed in each. The one in use is kept in memory. */
export class Themes {
  #active!: Active
  readonly drafts = new Map<string, Draft>()
  constructor(private forum: Forum) {}

  get #root() {
    return join(this.forum.config.dataDir, 'themes')
  }
  #dir = (row: { id: string; folder: string | null }) => (row.folder ? join(this.#root, row.folder) : join(bundledDir, row.id))
  #read = async (dir: string) => parseTheme(await readFile(join(dir, 'theme.json'), 'utf8'))
  #rows = () => this.forum.sql<Row[]>`SELECT id, folder, look, css, layouts FROM themes`
  #bundled = () => readdir(bundledDir)

  async #open(id: string): Promise<Active> {
    const row = (await this.#rows()).find((r) => r.id === id) ?? { id, folder: null, look: {}, css: '', layouts: {} }
    const dir = this.#dir(row)
    const theme = await this.#read(dir)
    return { theme, dir, row, base: `/theme-files/${id}/${row.folder?.split('/')[1] ?? theme.version}/` }
  }

  async load() {
    const { theme } = this.forum.settings.all
    try {
      this.#active = await this.#open(theme)
    } catch (err) {
      if (theme === STARTER) throw err
      // A missing or broken theme must not take the forum down.
      this.forum.report(`theme ${theme}`, err)
      this.#active = await this.#open(STARTER)
    }
  }

  // The theme in use

  get id() {
    return this.#active.theme.id
  }
  get fonts() {
    return this.#active.theme.fonts
  }
  get look(): Look {
    return joinLooks(this.#active.theme.look, this.#active.row.look)
  }
  get css() {
    return this.#active.row.css
  }
  get stylesheets() {
    return this.#active.theme.stylesheets.map((s) => this.#active.base + s)
  }
  variants = (type: string): Variant[] => this.#active.theme.variants[type] ?? []
  /** One style sheet with the style tokens and the admin's own CSS. */
  sheet = (look = this.look, css = this.css) => `${lookCss(look, this.fonts, this.#active.base)}${css}`
  get sheetUrl() {
    return `/theme.css?v=${stamp(this.sheet())}`
  }
  /** Of a kind of page, or of a page an extension makes: <extension>:<id>. */
  layout = (page: string): Layout => this.#active.row.layouts[page] ?? this.#active.theme.layouts[page as PageKind] ?? this.forum.ext.layouts.get(page)?.layout ?? {}
  isChanged = (page: string) => page in this.#active.row.layouts

  file(path: string): string | null {
    const { base, dir } = this.#active
    const name = path.startsWith(base) ? path.slice(base.length) : ''
    return allowed.test(name) && name.startsWith('files/') && !name.includes('..') ? join(dir, name) : null
  }

  // Changes

  async #change(set: Partial<Pick<Row, 'look' | 'css' | 'layouts'>>) {
    const { sql } = this.forum
    const row = { ...this.#active.row, ...set }
    await sql`INSERT INTO themes (id, look, css, layouts)
      VALUES (${row.id}, ${sql.json(row.look as any)}, ${row.css}, ${sql.json(row.layouts as any)})
      ON CONFLICT (id) DO UPDATE SET look = excluded.look, css = excluded.css, layouts = excluded.layouts`
    this.#active.row = row
  }
  saveLook = (look: Partial<Look>, css: string) => this.#change({ look, css })
  resetLook = () => this.#change({ look: {} })
  saveLayout = (page: string, layout: Layout) => this.#change({ layouts: { ...this.#active.row.layouts, [page]: layout } })
  resetLayout = (page: string) => {
    const { [page]: _, ...layouts } = this.#active.row.layouts
    return this.#change({ layouts })
  }

  // Installing

  async list(): Promise<({ theme: Theme; bundled: boolean; active: boolean } & FromMarketplace)[]> {
    const rows = new Map((await this.forum.sql<(Row & FromMarketplace)[]>`SELECT id, folder, source, latest, withdrawn FROM themes`).map((r) => [r.id, r]))
    const found = []
    for (const id of [...new Set([...(await this.#bundled()), ...rows.keys()])].sort()) {
      try {
        const theme = await this.#read(this.#dir(rows.get(id) ?? { id, folder: null }))
        found.push({ theme, bundled: !rows.get(id)?.folder, active: id === this.id,
          source: rows.get(id)?.source ?? null, latest: rows.get(id)?.latest ?? null, withdrawn: rows.get(id)?.withdrawn ?? null })
      } catch (err) {
        this.forum.report(`theme ${id}`, err)
      }
    }
    return found
  }

  /** Installs or updates a theme. What the admin changed in it stays. */
  async install(zip: Uint8Array, from?: Origin): Promise<Theme> {
    const files = readZip(zip, 'theme.json')
    for (const name of Object.keys(files)) if (!allowed.test(name)) throw new Error(t('A theme can’t hold this file: {name}', { name }))
    const theme = parseTheme(new TextDecoder().decode(files['theme.json']))
    mustBe(theme, from)
    for (const name of [...theme.stylesheets, ...theme.fonts.flatMap((f) => f.files.map((x) => x.file))]) {
      if (!files[name]) throw new Error(`The zip has no ${name}`)
    }
    if ((await this.#bundled()).includes(theme.id)) throw new Error(t('“{id}” comes with Phurmur and can’t be replaced', { id: theme.id }))
    for (const [name, data] of Object.entries(files).filter(([n]) => n.startsWith('images/'))) {
      const added = await this.forum.images.add(data, `${theme.name}, ${name.slice(7)}`)
      if (`images/${added}` !== name) throw new Error(t('{name} isn’t the image it says it is.', { name }))
      delete files[name]
    }
    const { sql } = this.forum
    const [old] = await sql<Row[]>`SELECT folder FROM themes WHERE id = ${theme.id}`
    const folder = `${theme.id}/${theme.version}-${randomBytes(4).toString('hex')}`
    await writeFiles(join(this.#root, folder), files)
    await sql`INSERT INTO themes (id, folder, source) VALUES (${theme.id}, ${folder}, ${from?.source ?? null})
      ON CONFLICT (id) DO UPDATE SET folder = excluded.folder, source = excluded.source, latest = NULL, withdrawn = NULL`
    if (theme.id === this.forum.settings.all.theme) await this.load()
    if (old?.folder) await rm(join(this.#root, old.folder), { recursive: true, force: true })
    return theme
  }

  async use(id: string) {
    await this.#open(id)
    await this.forum.settings.save(this.forum.sql, { theme: id })
    await this.load()
    this.drafts.clear()
  }

  /** Removes an installed theme with the changes made in it. False for the one in use and those that come with Phurmur. */
  async remove(id: string): Promise<boolean> {
    if (id === this.id || id === this.forum.settings.all.theme || (await this.#bundled()).includes(id)) return false
    await this.forum.sql`DELETE FROM themes WHERE id = ${id}`
    if (/^[a-z][a-z0-9-]+$/.test(id)) await rm(join(this.#root, id), { recursive: true, force: true })
    return true
  }

  /** The theme in use with every change, as a zip that another forum can install. */
  async export(as: { id: string; name: string; version: string; description: string }): Promise<Uint8Array> {
    const { theme, dir } = this.#active
    const files: Record<string, Uint8Array> = {}
    for (const name of await readdir(dir, { recursive: true })) {
      const path = name.replaceAll('\\', '/')
      if (allowed.test(path) && path !== 'theme.json') files[path] = await readFile(join(dir, name))
    }
    const stylesheets = [...theme.stylesheets]
    if (this.css.trim()) {
      let name = 'files/own.css'
      for (let n = 2; files[name]; n++) name = `files/own-${n}.css`
      files[name] = strToU8(this.css)
      stylesheets.push(name)
    }
    const layouts = Object.fromEntries((Object.keys(areas) as PageKind[]).map((page) => [page, this.#portable(this.layout(page))]))
    const manifest = { phurmurTheme: THEME_FORMAT, ...as, look: this.look, fonts: theme.fonts, stylesheets, variants: theme.variants, layouts }
    const text = JSON.stringify(manifest, null, 2)
    for (const file of new Set([...(text + this.css).matchAll(/[0-9a-f]{32}\.\w+/g)].map((m) => m[0]).filter((x) => imageFile.test(x)))) {
      const data = await this.forum.images.read(file)
      if (data) files[`images/${file}`] = data
    }
    files['theme.json'] = strToU8(text)
    return zipSync(files)
  }

  /** Leaves out what only makes sense here: sections, and HTML, which themes can't hold. */
  #portable(layout: Layout): Layout {
    const copy = structuredClone(layout)
    for (const block of everyBlock(copy)) {
      const def = this.forum.blocks.get(block.type)
      for (const f of def?.schema?.fields ?? []) if (f.type === 'section') delete block.data[f.name]
    }
    const clean = (l: Layout): Layout => Object.fromEntries(Object.entries(l).map(([k, list]) =>
      [k, list.filter((b) => b.type !== 'html').map((b) => ({ ...b, slots: clean(b.slots) }))]))
    return clean(copy)
  }
}
