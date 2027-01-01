// Puts the visual editor and the packages it uses into one file, public/editor.js, with their licences at the end.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const { outputFiles, metafile } = await build({
  entryPoints: ['src/editor/editor.ts'], bundle: true, minify: true, format: 'esm', target: 'es2022', write: false, metafile: true, logLevel: 'warning',
})
const packages = new Set(Object.keys(metafile.inputs).map((path) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1]).filter(Boolean))
const licences = await Promise.all([...packages].sort().map(async (folder) => {
  const file = (await readdir(folder)).find((name) => /^licen[cs]e/i.test(name))
  if (!file) throw new Error(`${folder} has no licence file`)
  return `${folder.split('node_modules/').at(-1)}\n\n${(await readFile(`${folder}/${file}`, 'utf8')).trim()}`
}))
await writeFile('public/editor.js', `${outputFiles[0].text}/*\nThis file contains:\n\n${licences.join('\n\n---\n\n').replaceAll('*/', '* /')}\n*/\n`)
