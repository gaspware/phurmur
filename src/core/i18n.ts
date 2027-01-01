import { AsyncLocalStorage } from 'node:async_hooks'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The English text is the key, so a missing translation shows English. A language is a file such as
 * languages/nb.json: a map from English to its own text. See docs/LANGUAGES.md.
 */
export type Texts = Record<string, string | Partial<Record<Intl.LDMLPluralRule, string>>>
const languages = new Map<string, Texts>([['en', {}]])
const current = new AsyncLocalStorage<string>()
let main = 'en'

const validCode = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
/** The languages in a folder, by code. Throws when a file isn't right, and says which. */
export function readLanguages(folder: string): Map<string, Texts> {
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    return new Map()
  }
  return new Map(names.filter((x) => x.endsWith('.json')).map((name) => {
    const code = name.slice(0, -5)
    const problem = (what: string) => new Error(`languages/${name}: ${what}`)
    if (!validCode.test(code)) throw problem('the name must be a language code, such as de.json')
    let texts: unknown
    try {
      texts = JSON.parse(readFileSync(join(folder, name), 'utf8'))
    } catch {
      throw problem('is not valid JSON')
    }
    const ok = (x: unknown) => typeof x === 'string' || (typeof x === 'object' && x !== null && 'other' in x && Object.values(x).every((y) => typeof y === 'string'))
    if (typeof texts !== 'object' || texts === null || Array.isArray(texts) || !Object.values(texts).every(ok)) throw problem('must map texts to texts')
    return [code, texts as Texts]
  }))
}
/** Adds languages, or texts to one that is there. What comes last wins. */
export const addLanguages = (more: Map<string, Texts>) => more.forEach((texts, code) => void languages.set(code, { ...languages.get(code), ...texts }))
addLanguages(readLanguages(fileURLToPath(new URL('../../languages', import.meta.url))))

export const isLanguage = (code: string) => languages.has(code)
/** Code and name, in the language itself. */
export const languageNames = (): [string, string][] => [...languages.keys()].map((code): [string, string] => {
  const name = new Intl.DisplayNames(code, { type: 'language' }).of(code) ?? code
  return [code, name.slice(0, 1).toLocaleUpperCase(code) + name.slice(1)]
}).sort((a, b) => a[1].localeCompare(b[1]))

/** The language of the forum, for everyone who didn't choose one. */
export const setMainLanguage = (code: string) => void (main = isLanguage(code) ? code : 'en')
/** The language of whoever this is for. */
export const language = () => current.getStore() ?? main
/** Runs something in the language of a member. Null is the forum's own, such as for what is stored. */
export const inLanguage = <T>(code: string | null | undefined, run: () => T): T => current.run(code && isLanguage(code) ? code : main, run)
/** The first language a browser asks for that the forum has. */
export function wantedLanguage(header: string | undefined): string | null {
  const wanted = (header ?? '').split(',').map((x) => x.split(';')[0]!.trim().toLowerCase())
  for (const code of wanted) {
    // no and nn are close enough to nb to be read by the same people.
    const short = code.split('-')[0]!
    const found = [code, short, ...(['no', 'nn'].includes(short) ? ['nb'] : [])].find(isLanguage)
    if (found) return found
  }
  return null
}

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, key) => String(values[key] ?? all))
const rules = new Map<string, Intl.PluralRules>()
const choose = (texts: Texts, key: string, n?: number): string | undefined => {
  const found = texts[key]
  if (found === undefined || typeof found === 'string') return found
  const code = language()
  if (!rules.has(code)) rules.set(code, new Intl.PluralRules(code))
  return found[rules.get(code)!.select(n ?? 0)] ?? found.other
}

/** t and tn with the texts of an extension before those of the forum. */
export function translator(own?: Map<string, Texts>) {
  const find = (key: string, n?: number) => {
    const mine = own?.get(language())
    return (mine && choose(mine, key, n)) ?? choose(languages.get(language()) ?? {}, key, n)
  }
  return {
    t: (text: string, values: Record<string, string | number> = {}): string => fill(find(text) ?? text, values),
    /** A language with more forms than two gives them all for the second text. */
    tn: (one: string, many: string, n: number, values: Record<string, string | number> = {}): string => {
      const forms = own?.get(language())?.[many] ?? languages.get(language())?.[many]
      const key = n === 1 && typeof forms !== 'object' ? one : many
      return fill(find(key, n) ?? key, { ...values, n })
    },
  }
}
export type Translator = ReturnType<typeof translator>
export const { t, tn } = translator()
/** The same text in every language, for finding it back in an email. */
export const everyLanguage = (text: string): string[] => [...languages.keys()].map((code) => inLanguage(code, () => t(text)))

const dates = new Map<string, Intl.DateTimeFormat>()
/** A date, or a date and time, in UTC. */
export function formatDate(at: Date, time = false): string {
  const key = `${language()} ${time}`
  if (!dates.has(key)) dates.set(key, new Intl.DateTimeFormat(language() === 'en' ? 'en-GB' : language(), { dateStyle: 'medium', ...(time ? { timeStyle: 'short' } : {}), timeZone: 'UTC' }))
  return dates.get(key)!.format(at)
}
export const formatNumber = (n: number) => n.toLocaleString(language() === 'en' ? 'en-GB' : language())
