import type { Block } from './layout.ts'
import { imageFile } from '../core/images.ts'

export type Option = string | { value: string; label: string }
export type BlockField = {
  name: string
  label: string
  /** A section is stored as its id, an image as its file name. html is for admins only and part of Phurmur. */
  type: 'text' | 'textarea' | 'number' | 'checkbox' | 'select' | 'url' | 'image' | 'section' | 'html'
  options?: Option[]
  default?: string | number | boolean
  help?: string
  min?: number
  max?: number
}
/** Looks to choose from. Each group gives the block a class: v-<name>-<value>. The first option is the default. */
export type Variant = { name: string; label: string; options: Option[] }
export type BlockSchema = { fields?: BlockField[]; slots?: string[]; variants?: Variant[] }
export type BlockInfo = {
  slug: string
  name: string
  category?: string
  description?: string
  schema?: BlockSchema
}

export const optionValue = (o: Option) => (typeof o === 'string' ? o : o.value)
const names = (list: { name: string }[]) => list.every((x) => /^[a-z][A-Za-z0-9_]{0,40}$/.test(x?.name)) && new Set(list.map((x) => x.name)).size === list.length
const fieldTypes: BlockField['type'][] = ['text', 'textarea', 'number', 'checkbox', 'select', 'url', 'image', 'section']

/** Throws with a message for the author when an extension's block isn't right. */
export function checkBlock({ slug, name, schema = {} }: BlockInfo) {
  const fail = (what: string): never => {
    throw new Error(`Block "${slug}": ${what}`)
  }
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(slug)) fail('the slug must be lowercase letters, numbers and -')
  if (typeof name !== 'string' || !name) fail('needs a name')
  const { fields = [], slots = [], variants = [] } = schema
  if (!names(fields) || !fields.every((f) => fieldTypes.includes(f.type) && typeof f.label === 'string')) fail('each field needs its own name, a label and a known type')
  if (!fields.every((f) => f.type !== 'select' || f.options?.length)) fail('a select field needs options')
  if (!names(slots.map((s) => ({ name: s })))) fail('each slot needs its own name')
  if (!names(variants) || !variants.every((v) => v.options?.length && v.options.every((o) => /^[a-z0-9-]{1,30}$/.test(optionValue(o))))) {
    fail('each variant needs its own name, and options with lowercase values')
  }
}

/** A path on this forum, a web address or an email link. Anything else becomes empty. */
export function safeUrl(value: string): string {
  if (/^[/#](?![/\\])/.test(value) || value === '/' || value === '#') return value
  return URL.canParse(value) && ['http:', 'https:', 'mailto:'].includes(new URL(value).protocol) ? value : ''
}

/** The values of a block's fields, always complete and of the right type. */
export function readData(fields: BlockField[], data: Block['data']): Record<string, any> {
  return Object.fromEntries(fields.map((f) => {
    const value = data[f.name] ?? f.default
    const text = value === undefined || value === null ? '' : String(value).slice(0, 50_000)
    switch (f.type) {
      case 'checkbox': return [f.name, value === true]
      case 'number': {
        const n = Number(text)
        const ok = text !== '' && Number.isFinite(n) ? n : Number(f.default ?? 0)
        return [f.name, Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, ok))]
      }
      case 'select': {
        const values = f.options!.map(optionValue)
        return [f.name, values.includes(text) ? text : String(f.default ?? values[0])]
      }
      case 'url': return [f.name, safeUrl(text.trim())]
      case 'image': return [f.name, imageFile.test(text) ? text : '']
      case 'section': return [f.name, /^[1-9]\d{0,17}$/.test(text) ? text : '']
      default: return [f.name, text]
    }
  }))
}

/** A theme's extra looks joined with the block's own. */
export function joinVariants(own: Variant[] = [], extra: Variant[] = []): Variant[] {
  const joined = own.map((v) => ({ ...v, options: [...v.options, ...(extra.find((e) => e.name === v.name)?.options ?? [])] }))
  return [...joined, ...extra.filter((e) => !own.some((v) => v.name === e.name))]
}
export const readVariants = (variants: Variant[], chosen: Block['variants']): Record<string, string> =>
  Object.fromEntries(variants.map((v) => {
    const values = v.options.map(optionValue)
    return [v.name, values.includes(chosen[v.name] ?? '') ? chosen[v.name]! : values[0]!]
  }))
