import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { strToU8 } from 'fflate'
import { readZip, writeFiles } from '../core/zip.ts'
import type { Origin } from '../marketplace/marketplace.ts'
import { mustBe } from '../marketplace/listing.ts'
import { parseManifest, type Manifest } from './manifest.ts'

/**
 * Unpacks an uploaded zip into a new folder. Every install gets its own folder, so
 * Node.js loads the new code instead of what it remembers from the old version.
 */
export async function unpack(zip: Uint8Array, root: string, from?: Origin): Promise<{ manifest: Manifest; folder: string }> {
  const files = readZip(zip, 'phurmur.json')
  const manifest = parseManifest(new TextDecoder().decode(files['phurmur.json']))
  mustBe(manifest, from)
  if (!files[manifest.entry]) throw new Error(`The zip has no ${manifest.entry}`)
  // Lets .js files use import, whatever the zip says.
  files['package.json'] ??= strToU8('{"type":"module"}\n')
  const folder = `${manifest.id}/${manifest.version}-${randomBytes(4).toString('hex')}`
  await writeFiles(join(root, folder), files)
  return { manifest, folder }
}
