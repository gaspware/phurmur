import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { unzipSync } from 'fflate'
import { parseManifest, type Manifest } from './manifest.ts'

const MAX_FILES = 1000
const MAX_BYTES = 50 * 1024 * 1024
const safePath = /^[A-Za-z0-9_@][A-Za-z0-9_@. +-]*(\/[A-Za-z0-9_@][A-Za-z0-9_@. +-]*)*$/

/**
 * Unpacks an uploaded zip into a new folder. Every install gets its own folder, so
 * Node.js loads the new code instead of what it remembers from the old version.
 */
export async function unpack(zip: Uint8Array, root: string): Promise<{ manifest: Manifest; folder: string }> {
  let files = 0
  let bytes = 0
  let contents: Record<string, Uint8Array>
  try {
    contents = unzipSync(zip, {
      filter: ({ name, originalSize }) => {
        if (name.endsWith('/')) return false
        // Added by macOS and never part of the extension.
        if (name.startsWith('__MACOSX/') || name.endsWith('.DS_Store')) return false
        if (++files > MAX_FILES || (bytes += originalSize) > MAX_BYTES) throw new Error('The zip is too large')
        if (!safePath.test(name)) throw new Error(`The zip has a file name that isn’t allowed: ${name}`)
        return true
      },
    })
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('The zip')) throw err
    throw new Error('That is not a zip file')
  }

  // The manifest is at the top, or in the single folder that many zip tools add.
  const names = Object.keys(contents)
  const at = names.includes('phurmur.json') ? '' : `${names[0]?.split('/')[0]}/`
  const text = contents[`${at}phurmur.json`]
  if (!text || !names.every((n) => n.startsWith(at))) throw new Error('The zip has no phurmur.json')
  const manifest = parseManifest(new TextDecoder().decode(text))
  if (!contents[at + manifest.entry]) throw new Error(`The zip has no ${manifest.entry}`)

  const folder = `${manifest.id}/${manifest.version}-${randomBytes(4).toString('hex')}`
  for (const name of names) {
    const target = join(root, folder, name.slice(at.length))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, contents[name]!)
  }
  // Lets .js files use import, whatever the zip says.
  if (!contents[`${at}package.json`]) await writeFile(join(root, folder, 'package.json'), '{"type":"module"}\n')
  return { manifest, folder }
}
