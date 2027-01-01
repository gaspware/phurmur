import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { after, test } from 'node:test'
import { coreBlocks } from '../src/blocks/core.tsx'
import { areas } from '../src/blocks/layout.ts'
import { optionValue } from '../src/blocks/types.ts'
import { API_VERSION } from '../src/extensions/api.ts'
import { capabilities } from '../src/extensions/manifest.ts'
import { choices, colourNames, lookCss, plainLook } from '../src/themes/look.ts'
import { THEME_FORMAT } from '../src/themes/manifest.ts'
import { testForum } from './helpers.ts'

// What extensions and themes are built on, each with the version it came in. Nothing in promise.json may be removed or given
// another meaning while that version is supported. For something new, raise API_VERSION or THEME_FORMAT and add it there with that
// number (PROMISE=write npm test -- does it). Before 1.0.0 it could still be added to version 1.

const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')
const f = await testForum()
after(() => f.close())

async function found() {
  const api = await read('../src/extensions/api.ts')
  const block = (start: string) => {
    const at = api.indexOf(`export type ${start} = `)
    return api.slice(at, api.indexOf('\n}', at))
  }
  const members = (text: string) => {
    const names: string[] = []
    let inside = ''
    for (const line of text.split('\n')) {
      const [, indent, name, rest] = /^( {2}| {4})(?:readonly )?'?([\w.]+)'?\??: ?(.*)$/.exec(line) ?? []
      if (!name) continue
      if (indent!.length === 2) inside = rest === '{' ? `${name}.` : ''
      if (indent!.length === 2) names.push(name)
      else if (inside) names.push(inside + name)
    }
    return names
  }
  const classes = /^Use the classes of the forum.*(?= Begin the names)/m.exec(await read('../docs/EXTENSIONS.md'))![0]
  const extensions = [
    ...members(block('ExtensionApi')), ...members(block('Events')).map((x) => `event ${x}`), ...members(block('Slots')).map((x) => `place ${x}`),
    ...Object.keys(capabilities).map((x) => `capability ${x}`),
    ...[...classes.matchAll(/`(-?[a-z][a-z-]*)`/g)].map((m) => `class ${m[1]!.startsWith('-') ? `colour${m[1]}` : m[1]}`).filter((x) => x !== 'class ul'),
  ]
  const themes = [
    ...Object.entries(areas).flatMap(([page, names]) => names.map((x) => `area ${page}.${x}`)),
    ...Object.entries(choices).flatMap(([key, options]) => options.map((x) => `look ${key}=${x}`)),
    ...colourNames.map((x) => `colour ${x}`),
    ...new Set([...lookCss(plainLook).matchAll(/--ph-[a-z-]+(?=:)/g)].map((m) => `token ${m[0]}`)),
    ...coreBlocks(f.forum).flatMap(({ slug, schema = {} }) => [
      `block ${slug}`, ...(schema.fields ?? []).map((x) => `block ${slug} field ${x.name}`), ...(schema.slots ?? []).map((x) => `block ${slug} slot ${x}`),
      ...(schema.variants ?? []).flatMap((v) => v.options.map((o) => `block ${slug} variant ${v.name}=${optionValue(o)}`)),
    ]),
  ]
  return { extensions, themes }
}

test('what extensions and themes are built on stays', async () => {
  const now = await found()
  const file = new URL('promise.json', import.meta.url)
  const promised: Record<keyof typeof now, Record<string, number>> = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : { extensions: {}, themes: {} }
  for (const [kind, latest] of [['extensions', API_VERSION], ['themes', THEME_FORMAT]] as const) {
    assert.ok(now[kind].length > 60)
    if (process.env.PROMISE === 'write') for (const x of now[kind]) promised[kind][x] ??= latest
    for (const [x, version] of Object.entries(promised[kind])) {
      assert.ok(now[kind].includes(x), `“${x}” is promised to ${kind} since version ${version}, but it is gone`)
      assert.ok(version <= latest, `“${x}” came in version ${version}, so the version must be at least that`)
    }
    for (const x of now[kind]) assert.ok(x in promised[kind], `“${x}” is new for ${kind}. Raise the version and add it to test/promise.json`)
  }
  if (process.env.PROMISE === 'write') await writeFile(file, `${JSON.stringify(promised, null, 2)}\n`)
})
