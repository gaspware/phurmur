import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Db, Sql } from '../db/client.ts'
import { t } from './i18n.ts'
import { kindOf } from './images.ts'
import { stripImage } from './strip.ts'

const MB = 1024 * 1024
export const MAX_IMAGE = 8 * MB
export const MAX_AVATAR = 1 * MB
const uploadFile = /^[0-9a-f]{32}\.(png|jpg|gif|webp|file)$/

/** The most an admin can allow for one file. */
export const MAX_FILE_MB = 50
/** Reads the endings of files with commas or spaces between them. Null when one can't be right. */
export function parseTypes(text: string): string[] | null {
  const types = [...new Set(text.toLowerCase().split(/[\s,]+/).map((x) => x.replace(/^\./, '')).filter(Boolean))]
  return types.length <= 100 && types.every((x) => /^[a-z0-9]{1,12}$/.test(x)) ? types : null
}
const fileSize = (bytes: number) => (bytes < MB / 10 ? `${Math.max(1, Math.round(bytes / 1024))} kB` : `${(bytes / MB).toFixed(1).replace('.0', '')} MB`)

/** Members' images and files. The names are random, because anyone who knows an address can open it. */
export class Uploads {
  constructor(private sql: Sql, private dir: string) {}

  async add(userId: string | null, data: Uint8Array, max = MAX_IMAGE): Promise<string> {
    if (data.length > max) throw new Error(t('That image is too large. It may be at most {n} MB.', { n: max / MB }))
    const kind = kindOf(data)
    if (!kind || kind === 'svg') throw new Error(t('That is not an image Phurmur can use. Choose a PNG, JPEG, WebP or GIF file.'))
    const clean = stripImage(Buffer.from(data), kind)
    if (!clean) throw new Error(t('That image seems to be damaged.'))
    const file = `${randomBytes(16).toString('hex')}.${kind}`
    await mkdir(this.dir, { recursive: true })
    await writeFile(join(this.dir, file), clean)
    await this.sql`INSERT INTO uploads (file, user_id, size) VALUES (${file}, ${userId}, ${clean.length})`
    return file
  }

  /** Any other file. It is only ever downloaded, so what is in it doesn't matter here. Returns the Markdown for it. */
  async addFile(userId: string, data: Uint8Array, called: string, { types, mb }: { types: string[]; mb: number }): Promise<string> {
    const name = called.normalize('NFC').split(/[\\/]/).at(-1)!.replace(/[\p{C}"]/gu, '').trim().replace(/^(.{1,100}).*?(\.[^.]{1,12})?$/su, '$1$2')
    const ending = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
    if (!types.includes(ending)) throw new Error(t('Files of this kind can’t be added here. These can: {types}', { types: types.join(', ') }))
    if (data.length > mb * MB) throw new Error(t('That file is too large. It may be at most {n} MB.', { n: mb }))
    const file = `${randomBytes(16).toString('hex')}.file`
    await mkdir(this.dir, { recursive: true })
    await writeFile(join(this.dir, file), data)
    await this.sql`INSERT INTO uploads (file, user_id, size, name) VALUES (${file}, ${userId}, ${data.length}, ${name})`
    return `[${name.replace(/[\\`*_[\]~|<&]/g, '\\$&')} (${fileSize(data.length)})](/uploads/${file})`
  }

  /** What a file was called when it was added. */
  nameOf = async (file: string) => (await this.sql<{ name: string }[]>`SELECT name FROM uploads WHERE file = ${file}`)[0]?.name

  read = (file: string) => (uploadFile.test(file) ? readFile(join(this.dir, file)).catch(() => null) : Promise.resolve(null))

  /** Removes what nothing uses. Someone may still be writing, so new ones stay for a day, unless the account is gone. */
  async cleanUp() {
    const gone = await this.sql<{ file: string }[]>`
      DELETE FROM uploads up WHERE (up.created_at < now() - interval '1 day' OR up.user_id IS NULL)
        AND NOT EXISTS (SELECT 1 FROM post_uploads WHERE file = up.file)
        AND NOT EXISTS (SELECT 1 FROM message_uploads WHERE file = up.file)
        AND NOT EXISTS (SELECT 1 FROM users WHERE avatar = up.file)
        AND NOT EXISTS (SELECT 1 FROM link_previews WHERE image = up.file)
        AND NOT EXISTS (SELECT 1 FROM drafts WHERE strpos(body, up.file) > 0)
      RETURNING file`
    for (const { file } of gone) await rm(join(this.dir, file), { force: true })
  }
}

const uploadsIn = (body: string) => [...body.matchAll(/\/uploads\/([0-9a-f]{32}\.\w+)/g)].map((m) => m[1]!)
/** Remembers which images and files a post has. Ones an edit took out stay, for the earlier version. */
export const keepUploads = (db: Db, postId: string, body: string) => {
  const files = uploadsIn(body)
  return files.length ? db`INSERT INTO post_uploads (post_id, file) SELECT ${postId}, file FROM uploads WHERE file = ANY (${files}) ON CONFLICT DO NOTHING` : null
}
export const keepMessageUploads = (db: Db, messageId: string, body: string) => {
  const files = uploadsIn(body)
  return files.length ? db`INSERT INTO message_uploads (message_id, file) SELECT ${messageId}, file FROM uploads WHERE file = ANY (${files}) ON CONFLICT DO NOTHING` : null
}
