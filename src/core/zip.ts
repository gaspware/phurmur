import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { unzipSync } from 'fflate'

const MAX_FILES = 1000
const MAX_BYTES = 50 * 1024 * 1024
const safePath = /^[A-Za-z0-9_@][A-Za-z0-9_@. +-]*(\/[A-Za-z0-9_@][A-Za-z0-9_@. +-]*)*$/

/** The files in an uploaded zip, with paths next to its manifest. Throws with a message for the admin. */
export function readZip(zip: Uint8Array, manifest: string): Record<string, Uint8Array> {
  let files = 0
  let bytes = 0
  let contents: Record<string, Uint8Array>
  try {
    contents = unzipSync(zip, {
      filter: ({ name, originalSize }) => {
        if (name.endsWith('/')) return false
        // Added by macOS and never part of the package.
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
  const at = names.includes(manifest) ? '' : `${names[0]?.split('/')[0]}/`
  if (!contents[at + manifest] || !names.every((n) => n.startsWith(at))) throw new Error(`The zip has no ${manifest}`)
  return Object.fromEntries(names.map((n) => [n.slice(at.length), contents[n]!]))
}

export async function writeFiles(folder: string, files: Record<string, Uint8Array>) {
  for (const [name, data] of Object.entries(files)) {
    const target = join(folder, name)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data)
  }
}
