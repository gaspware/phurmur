import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Sql } from '../db/client.ts'
import { t } from './i18n.ts'

export type Image = { file: string; name: string; createdAt: Date }
export const imageFile = /^[0-9a-f]{32}\.(png|jpg|gif|webp|svg)$/

const text = (data: Uint8Array, from: number, to: number) => Buffer.from(data.subarray(from, to)).toString('latin1')
/** Goes by the contents, because a name can say anything. */
export function kindOf(data: Uint8Array): string | null {
  if (text(data, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png'
  if (text(data, 0, 3) === '\xff\xd8\xff') return 'jpg'
  if (/^GIF8[79]a$/.test(text(data, 0, 6))) return 'gif'
  if (text(data, 0, 4) === 'RIFF' && text(data, 8, 12) === 'WEBP') return 'webp'
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--(?:(?!-->)[\s\S])*-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(new TextDecoder().decode(data.subarray(0, 2000)))) return 'svg'
  return null
}

/**
 * Images for the logo and for blocks. A file is named after its contents, so the same
 * image has the same address on every forum and a theme can carry it along.
 */
export class Images {
  constructor(private sql: Sql, private dir: string) {}

  list = () => this.sql<Image[]>`SELECT file, name, created_at AS "createdAt" FROM images ORDER BY created_at DESC, file`

  async add(data: Uint8Array, name: string): Promise<string> {
    const kind = kindOf(data)
    if (!kind) throw new Error(t('That is not an image Phurmur can use. Choose a PNG, JPEG, WebP, GIF or SVG file.'))
    const file = `${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${kind}`
    await mkdir(this.dir, { recursive: true })
    await writeFile(join(this.dir, file), data)
    await this.sql`INSERT INTO images (file, name) VALUES (${file}, ${name.slice(0, 200) || file}) ON CONFLICT DO NOTHING`
    return file
  }

  read = (file: string) => (imageFile.test(file) ? readFile(join(this.dir, file)).catch(() => null) : Promise.resolve(null))

  /** False when a layout, a page or the settings still use it. */
  async remove(file: string): Promise<boolean> {
    if (!imageFile.test(file)) return true
    const used = await this.sql`
      SELECT 1 FROM themes WHERE strpos(layouts::text || css, ${file}) > 0
      UNION ALL SELECT 1 FROM pages WHERE strpos(layout::text, ${file}) > 0
      UNION ALL SELECT 1 FROM settings WHERE strpos(value::text, ${file}) > 0 LIMIT 1`
    if (used.length) return false
    await this.sql`DELETE FROM images WHERE file = ${file}`
    await rm(join(this.dir, file), { force: true })
    return true
  }
}
