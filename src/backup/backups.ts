import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { text } from 'node:stream/consumers'
import { createGunzip, createGzip } from 'node:zlib'
import type { Config } from '../config.ts'
import type { Sql } from '../db/client.ts'
import { version } from '../web/version.ts'
import { dump, load, type Schema } from './database.ts'
import { readTar, writeTar, type Entry } from './tar.ts'

/** Made by an admin, every day, or just before a new version changes the database. */
export type Kind = 'manual' | 'daily' | 'upgrade'
export type Backup = { file: string; kind: Kind | 'uploaded'; at: Date; version: string | null; size: number }
type About = { phurmurBackup: 1; version: string; at: string; files: boolean; schemas: Schema[] }

const FORMAT = 1
/** What belongs to the forum in DATA_DIR. Backups themselves, and anything unknown, stay out. */
const PARTS = ['secret.key', 'images', 'uploads', 'themes', 'extensions', 'languages']
const KEEP: Partial<Record<Kind, number>> = { daily: 3, upgrade: 3 }
const named = /^phurmur-(\d{8}-\d{6})-(manual|daily|upgrade)-v([\w.-]+)\.tar\.gz$/
const safeName = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,150}\.tar\.gz$/
const safePath = (name: string) => !/[\\\0]/.test(name) && name.split('/').every((part) => part && part !== '.' && part !== '..')
const at = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url))

/** Makes backups of the database and the files of the forum, and puts them back. */
export class Backups {
  constructor(private config: Config) {}

  get #pending() {
    return join(this.config.dataDir, 'restore.json')
  }
  /** Where a backup with this name is. Null for a name that can't be one. */
  path = (file: string) => (safeName.test(file) ? join(this.config.backupDir, file) : null)

  async list(): Promise<Backup[]> {
    const files = (await readdir(this.config.backupDir).catch(() => [])).filter((f) => safeName.test(f))
    const found = await Promise.all(files.map(async (file): Promise<Backup | null> => {
      const info = await stat(join(this.config.backupDir, file)).catch(() => null)
      const [, , kind, v] = named.exec(file) ?? []
      return info?.isFile() ? { file, kind: (kind as Kind) ?? 'uploaded', at: info.mtime, version: v ?? null, size: info.size } : null
    }))
    return found.filter((b) => b !== null).sort((a, b) => b.at.getTime() - a.at.getTime())
  }

  /** Before an upgrade only the database changes, so the files are left out to be quick. */
  async create(sql: Sql, kind: Kind, from = version): Promise<string> {
    const { backupDir, dataDir } = this.config
    const files = kind !== 'upgrade'
    await mkdir(backupDir, { recursive: true, mode: 0o700 })
    const [db] = await sql<{ size: number }[]>`SELECT pg_database_size(current_database())::float AS size`
    const disk = await statfs(backupDir)
    // A rough guess. When it turns out to be wrong, the unfinished backup is removed again.
    const needed = db!.size + (files ? await sizeOf(dataDir) : 0)
    if (disk.bavail * disk.bsize < needed) throw new Error(`There is not enough space for a backup. It may need ${Math.ceil(needed / 1e6)} MB.`)
    const work = await mkdtemp(join(backupDir, '.making-'))
    try {
      const now = new Date()
      const schemas = await dump(sql, work)
      const about: About = { phurmurBackup: FORMAT, version: from, at: now.toISOString(), files, schemas }
      async function* entries(): AsyncGenerator<Entry> {
        yield { name: 'phurmur-backup.json', text: JSON.stringify(about) }
        for (const t of schemas.flatMap((s) => s.tables)) yield { name: `database/${t.file}`, path: join(work, t.file) }
        // After the database, so every image it knows is already there.
        if (files) for await (const name of filesBelow(dataDir, PARTS)) yield { name: `files/${name}`, path: join(dataDir, name) }
      }
      const made = join(work, 'done.tar.gz')
      await pipeline(writeTar(entries()), createGzip({ level: 4 }), createWriteStream(made, { mode: 0o600, flush: true }))
      // Only a finished backup gets its name. Two can be made within a second.
      let file: string
      for (let second = now.getTime(); ; second += 1000) {
        const stamp = new Date(second).toISOString().replace(/\.\d+Z$/, '').replaceAll(/[-:]/g, '').replace('T', '-')
        file = `phurmur-${stamp}-${kind}-v${from}.tar.gz`
        if (!(await stat(join(backupDir, file)).catch(() => null))) break
      }
      await rename(made, join(backupDir, file))
      const old = (await this.list()).filter((b) => b.kind === kind && b.file !== file).slice((KEEP[kind] ?? Infinity) - 1)
      for (const b of old) await this.remove(b.file)
      return file
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }

  async remove(file: string) {
    const path = this.path(file)
    if (path) await rm(path, { force: true })
  }

  /** Looks at a backup without changing anything. Throws when it can't be used. */
  async #unpack(file: string, into: string): Promise<About> {
    const path = this.path(file)
    if (!path || !(await stat(path).catch(() => null))) throw new Error('That backup is gone')
    let about: About | undefined
    await mkdir(join(into, 'database'), { recursive: true })
    const gunzip = createGunzip()
    const reading = createReadStream(path)
    reading.on('error', (err) => gunzip.destroy(err))
    try {
      await readTar(reading.pipe(gunzip), async (name, size, body) => {
        if (!about) {
          if (name !== 'phurmur-backup.json' || size > 10e6) throw new Error('That is not a backup of Phurmur')
          about = JSON.parse(await text(body)) as About
          if (about.phurmurBackup !== FORMAT) throw new Error('This backup was made by a newer Phurmur. Upgrade first')
          return
        }
        const [top, ...rest] = name.split('/')
        const ok = top === 'database' ? /^\d+-\d+\.copy$/.test(rest.join('/')) : top === 'files' && PARTS.includes(rest[0]!)
        if (!ok || !safePath(name)) throw new Error(`The backup holds something unexpected: ${name}`)
        const target = join(into, name)
        await mkdir(dirname(target), { recursive: true })
        await pipeline(body, createWriteStream(target, { mode: 0o600 }))
      })
    } catch (err) {
      reading.destroy()
      const { code } = err as NodeJS.ErrnoException
      throw code?.startsWith('Z_') ? new Error('The file is damaged or not a backup of Phurmur') : err
    }
    if (!about) throw new Error('That is not a backup of Phurmur')
    const known = await readdir(at('migrations'))
    if (about.schemas.find((s) => s.name === 'public')?.migrations.some((m) => !known.includes(m)) ?? true) {
      throw new Error(`This backup is from Phurmur ${about.version}. Install that version or a newer one first`)
    }
    return about
  }

  /** Checks a backup and plans its restore for the next start, when nothing else uses the database. */
  async plan(file: string) {
    const work = await this.#work()
    try {
      await this.#unpack(file, work)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
    await writeFile(this.#pending, JSON.stringify({ file }))
  }
  /** On the same disk as the data, so its folders can be moved into place. */
  #work = () => mkdtemp(join(this.config.dataDir, '.restoring-'))

  /** Does what plan asked for. Runs before anything else, and starts over if it was cut off. */
  async finishRestore(sql: Sql): Promise<{ file: string; problems: string[]; failed: boolean } | null> {
    const { dataDir, backupDir } = this.config
    // There from the start, so someone can put a file in it.
    await mkdir(backupDir, { recursive: true, mode: 0o700 })
    for (const dir of [dataDir, backupDir]) {
      for (const name of await readdir(dir).catch(() => [])) if (/^\.(restoring|making|receiving)-/.test(name)) await rm(join(dir, name), { recursive: true, force: true })
    }
    const planned = await readFile(this.#pending, 'utf8').catch(() => null)
    if (planned === null) return null
    const { file } = JSON.parse(planned) as { file: string }
    const work = await this.#work()
    let problems: string[]
    let loaded = false
    try {
      const about = await this.#unpack(file, work)
      const from = about.files ? join(work, 'files') : dataDir
      const folders = await extensionFolders(about, join(work, 'database'))
      const known = new Set(await readdir(at('extensions')))
      problems = await load(sql, about.schemas, join(work, 'database'), (schema) => {
        if (schema === 'public') return at('migrations')
        const row = folders.find((x) => `ext_${x.id.replaceAll('-', '_')}` === schema)
        if (!row) return null
        return row.folder ? join(from, 'extensions', row.folder, 'migrations') : known.has(row.id) ? at(`extensions/${row.id}/migrations`) : null
      })
      loaded = true
      if (about.files) {
        for (const part of PARTS) {
          await rm(join(dataDir, part), { recursive: true, force: true })
          await rename(join(work, 'files', part), join(dataDir, part)).catch((err) => {
            if (err.code !== 'ENOENT') throw err
          })
        }
      }
      await rm(this.#pending)
      return { file, problems, failed: false }
    } catch (err) {
      // The database is from the backup but the files aren't yet, so the next start has to try again.
      if (loaded) throw err
      await rm(this.#pending, { force: true })
      return { file, problems: [err instanceof Error ? err.message : String(err)], failed: true }
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }
}

async function* filesBelow(dir: string, parts: string[]): AsyncGenerator<string> {
  for (const part of parts) {
    const info = await stat(join(dir, part)).catch(() => null)
    if (info?.isFile()) yield part
    if (!info?.isDirectory()) continue
    for (const entry of await readdir(join(dir, part), { recursive: true, withFileTypes: true })) {
      const name = relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
      // One that was deleted a moment ago isn't needed.
      if (entry.isFile() && (await stat(join(dir, name)).catch(() => null))) yield name
    }
  }
}
async function sizeOf(dir: string): Promise<number> {
  let size = 0
  for await (const name of filesBelow(dir, PARTS)) size += (await stat(join(dir, name)).catch(() => null))?.size ?? 0
  return size
}

/** Where the backup's extensions had their files, which is known only from their table. */
async function extensionFolders(about: About, dir: string): Promise<{ id: string; folder: string | null }[]> {
  const table = about.schemas.find((s) => s.name === 'public')?.tables.find((x) => x.name === 'extensions')
  if (!table) return []
  const [id, folder] = [table.columns.indexOf('id'), table.columns.indexOf('folder')]
  return (await readFile(join(dir, table.file), 'utf8')).split('\n').filter(Boolean).map((line) => {
    const fields = line.split('\t')
    const name = fields[folder]
    return { id: fields[id]!, folder: name && /^[a-z0-9-]+\/[A-Za-z0-9.-]+$/.test(name) ? name : null }
  })
}
