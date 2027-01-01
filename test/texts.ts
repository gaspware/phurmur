import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readLanguages, type Texts } from '../src/core/i18n.ts'
import { corePermissions } from '../src/core/permissions.ts'
import { capabilities } from '../src/extensions/manifest.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const quoted = String.raw`'((?:[^'\\]|\\.)*)'`
const read = (text: string) => text.replace(/\\(n|.)/g, (_, c) => (c === 'n' ? '\n' : c))

/** The English texts in some code: what t and tn are called with, also in "a ? 'b' : 'c'". */
function textsIn(code: string): string[] {
  const found: string[] = []
  for (const m of code.matchAll(new RegExp(String.raw`\bt\(\s*${quoted}`, 'g'))) found.push(m[1]!)
  for (const m of code.matchAll(new RegExp(String.raw`\bt\([^'()]*\?\s*${quoted}\s*:\s*${quoted}`, 'g'))) found.push(m[1]!, m[2]!)
  for (const m of code.matchAll(new RegExp(String.raw`\btn\(\s*${quoted},\s*${quoted}`, 'g'))) found.push(m[1]!, m[2]!)
  return found.map(read)
}
/** Lists such as src/forum/texts.ts, where each text is by itself. */
const listed = (code: string) => [...code.slice(code.indexOf('['), code.lastIndexOf('].map(')).replace(/\/\/.*$/gm, '').matchAll(new RegExp(quoted, 'g'))].map((m) => read(m[1]!))

/** Every text of Phurmur itself. */
export function coreTexts(): Set<string> {
  const files = globSync('src/**/*.{ts,tsx}', { cwd: root }).filter((x) => !x.startsWith(join('src', 'editor')))
  const code = (name: string) => readFileSync(join(root, name), 'utf8')
  return new Set([
    ...files.flatMap((name) => textsIn(code(name))), ...listed(code('src/forum/texts.ts')), ...listed(code('src/admin/texts.ts')),
    ...corePermissions.map((p) => p.label), ...Object.values(capabilities), 'Guests', 'Members', 'Moderators', 'Admins', 'Write your reply above this line',
    JSON.parse(readFileSync(join(root, 'themes', 'starter', 'theme.json'), 'utf8')).description as string,
  ])
}
/** Every text of an extension that comes with Phurmur. */
export function extensionTexts(id: string): Set<string> {
  const code = readFileSync(join(root, 'extensions', id, 'index.js'), 'utf8')
  const manifest = JSON.parse(readFileSync(join(root, 'extensions', id, 'phurmur.json'), 'utf8'))
  const labels = [...code.matchAll(new RegExp(String.raw`\b(?:label|description|help|name|default): ${quoted}`, 'g'))].map((m) => read(m[1]!)).filter((x) => /^[A-Z]/.test(x))
  return new Set([...textsIn(code), ...labels, manifest.name, manifest.description, ...(manifest.settings ?? []).flatMap((s: { label: string; help?: string; default?: unknown }) => [
    s.label, ...(s.help ? [s.help] : []),
    // The names in a list such as "👍 Like".
    ...(typeof s.default === 'string' ? s.default.split('\n').map((x) => x.replace(/^\P{L}+/u, '')).filter(Boolean) : []),
  ])])
}

const names = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join()
const compare = (wanted: Set<string>, texts: Texts) => ({
  missing: [...wanted].filter((x) => !(x in texts)),
  unknown: Object.keys(texts).filter((x) => !wanted.has(x)),
  // A text for one may leave out {n}.
  wrong: Object.entries(texts).filter(([en, own]) => (typeof own === 'string' ? [own] : Object.values(own)).some((x) => names(x) !== names(en) && names(x) !== names(en.replace('{n}', '')))).map(([en]) => en),
})
/** How complete each language is, in Phurmur and in the extensions that come with it. */
export function missingTexts(more?: string) {
  const core = readLanguages(join(root, 'languages'))
  if (more && !core.has(more)) core.set(more, {})
  return [...core].flatMap(([code, texts]) => [
    { code, file: `languages/${code}.json`, ...compare(coreTexts(), texts) },
    ...readdirSync(join(root, 'extensions')).filter((id) => existsSync(join(root, 'extensions', id, 'phurmur.json'))).map((id) => (
      { code, file: `extensions/${id}/languages/${code}.json`, ...compare(extensionTexts(id), readLanguages(join(root, 'extensions', id, 'languages')).get(code) ?? {}) })),
  ])
}
