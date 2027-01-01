import { areas, everyBlock, readLayout, type Layout, type PageKind } from '../blocks/layout.ts'
import { optionValue, type Option, type Variant } from '../blocks/types.ts'
import { readLook, type Font, type Look } from './look.ts'

export const THEME_FORMAT = 1
export type Theme = {
  id: string
  name: string
  version: string
  description: string
  look: Partial<Look>
  fonts: Font[]
  stylesheets: string[]
  /** Extra looks for blocks, by block type. */
  variants: Record<string, Variant[]>
  layouts: Partial<Record<PageKind, Layout>>
}

const file = /^files\/[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Reads theme.json. Throws with a message for whoever made or installs the theme. */
export function parseTheme(text: string): Theme {
  const fail = (message: string): never => {
    throw new Error(`theme.json: ${message}`)
  }
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch {
    return fail('is not valid JSON')
  }
  if (!isObject(raw)) return fail('must be an object')
  if (!Number.isInteger(raw.phurmurTheme) || raw.phurmurTheme < 1) return fail('"phurmurTheme" must be the number of the theme format')
  if (raw.phurmurTheme > THEME_FORMAT) return fail(`needs theme format ${raw.phurmurTheme}, but this Phurmur has ${THEME_FORMAT}. Upgrade Phurmur first`)
  const str = (key: string, pattern: RegExp, fallback?: string): string => {
    const value = raw[key] ?? fallback
    return typeof value === 'string' && pattern.test(value) ? value : fail(`"${key}" is missing or not valid`)
  }

  const fonts = raw.fonts ?? []
  if (!Array.isArray(fonts) || !fonts.every((f) => isObject(f) && /^[A-Za-z][A-Za-z0-9 ]{0,40}$/.test(f.name) && Array.isArray(f.files) && f.files.length
    && f.files.every((x: any) => isObject(x) && file.test(x.file) && x.file.endsWith('.woff2') && /^\d{3}( \d{3})?$/.test(String(x.weight ?? 400)) && ['normal', 'italic', undefined].includes(x.style)))) {
    return fail('each font needs a name, and .woff2 files inside "files/"')
  }
  const stylesheets = raw.stylesheets ?? []
  if (!Array.isArray(stylesheets) || !stylesheets.every((s) => typeof s === 'string' && file.test(s) && s.endsWith('.css'))) {
    return fail('"stylesheets" must list .css files inside "files/"')
  }
  const variants = raw.variants ?? {}
  if (!isObject(variants) || !Object.values(variants).every((list) => Array.isArray(list) && list.every((v) => isObject(v)
    && /^[a-z][A-Za-z0-9_]{0,40}$/.test(v.name) && typeof v.label === 'string' && Array.isArray(v.options) && v.options.length
    && v.options.every((o: any) => (typeof o === 'string' || (isObject(o) && typeof o.label === 'string')) && /^[a-z0-9-]{1,30}$/.test(optionValue(o as Option)))))) {
    return fail('each entry in "variants" needs a name, a label and options with lowercase values')
  }
  const layouts: Theme['layouts'] = {}
  for (const page of Object.keys(areas) as PageKind[]) {
    if (raw.layouts?.[page] === undefined) continue
    try {
      layouts[page] = readLayout(raw.layouts[page], areas[page])
    } catch (err) {
      fail(`"layouts.${page}": ${(err as Error).message}`)
    }
    // Keeps the promise that installing a theme is safe.
    for (const b of everyBlock(layouts[page]!)) if (b.type === 'html') fail('a theme can’t hold HTML blocks')
  }
  return {
    id: str('id', /^[a-z][a-z0-9-]{1,30}$/), name: str('name', /^.{1,60}$/),
    version: str('version', /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/), description: str('description', /^.{0,300}$/, ''),
    look: readLook(raw.look), stylesheets, variants, layouts,
    fonts: fonts.map((f: any) => ({ name: f.name, files: f.files.map((x: any) => ({ file: x.file, weight: String(x.weight ?? 400), style: x.style ?? 'normal' })) })),
  }
}
