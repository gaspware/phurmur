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
const uploadFile = /^[0-9a-f]{32}\.(png|jpg|gif|webp)$/

/** Members' images. The names are random, because anyone who knows an address can open it. */
export class Uploads {
  constructor(private sql: Sql, private dir: string) {}

  async add(userId: string, data: Uint8Array, max = MAX_IMAGE): Promise<string> {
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

  read = (file: string) => (uploadFile.test(file) ? readFile(join(this.dir, file)).catch(() => null) : Promise.resolve(null))

  /** Removes what nothing uses. Someone may still be writing, so new ones stay for a day, unless the account is gone. */
  async cleanUp() {
    const gone = await this.sql<{ file: string }[]>`
      DELETE FROM uploads up WHERE (up.created_at < now() - interval '1 day' OR up.user_id IS NULL)
        AND NOT EXISTS (SELECT 1 FROM post_uploads WHERE file = up.file)
        AND NOT EXISTS (SELECT 1 FROM users WHERE avatar = up.file)
        AND NOT EXISTS (SELECT 1 FROM drafts WHERE strpos(body, up.file) > 0)
      RETURNING file`
    for (const { file } of gone) await rm(join(this.dir, file), { force: true })
  }
}

/** Remembers which images a post shows. Ones an edit took out stay, for the earlier version. */
export const keepUploads = (db: Db, postId: string, body: string) => {
  const files = [...body.matchAll(/\/uploads\/([0-9a-f]{32}\.\w+)/g)].map((m) => m[1]!)
  return files.length ? db`INSERT INTO post_uploads (post_id, file) SELECT ${postId}, file FROM uploads WHERE file = ANY (${files}) ON CONFLICT DO NOTHING` : null
}
