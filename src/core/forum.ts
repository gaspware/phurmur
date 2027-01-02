import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BlockTypes } from '../blocks/registry.ts'
import type { Config } from '../config.ts'
import { connect, type Db, type Sql } from '../db/client.ts'
import { migrate, needsUpdate } from '../db/migrate.ts'
import { ExtensionHost } from '../extensions/host.ts'
import { Engines } from '../forum/engines.ts'
import { Previews } from '../forum/previews.ts'
import * as q from '../forum/queries.ts'
import { cleanTags } from '../forum/tags.ts'
import { cleanUp, createUser, findMember, findPerson } from '../members/queries.ts'
import { Devices } from '../members/devices.ts'
import { MailIn, mailInReady } from '../members/mail-in.ts'
import { levelsJob } from '../members/levels.ts'
import { Notices } from '../members/notices.ts'
import { Spam } from '../members/spam.ts'
import { sendSummaries } from '../members/summary.ts'
import { cleanConversations } from '../messages/queries.ts'
import { Backups } from '../backup/backups.ts'
import { Marketplace } from '../marketplace/marketplace.ts'
import { openVault, type Vault } from './crypto.ts'
import { addLanguages, language, readLanguages, t } from './i18n.ts'
import { Images } from './images.ts'
import { Jobs, type JobHandler } from './jobs.ts'
import { Live } from './live.ts'
import { sendMail, type Mail } from './mail.ts'
import { Permissions, whoOf } from './permissions.ts'
import { SettingsStore } from './settings.ts'
import { Stats } from './stats.ts'
import { Updates } from './updates.ts'
import { Uploads } from './uploads.ts'
import { version } from '../web/version.ts'
import { Themes } from '../themes/store.ts'

/** Everything the web pages, jobs and extensions share. One per process. */
export class Forum {
  readonly settings: SettingsStore
  readonly permissions = new Permissions()
  readonly jobs: Jobs
  readonly live = new Live()
  readonly stats: Stats
  readonly ext: ExtensionHost
  readonly images: Images
  readonly uploads: Uploads
  readonly notices: Notices
  readonly devices: Devices
  readonly mailIn: MailIn
  readonly spam: Spam
  readonly previews: Previews
  readonly engines: Engines
  readonly themes: Themes
  readonly blocks: BlockTypes
  readonly marketplace: Marketplace
  readonly backups: Backups
  readonly updates: Updates
  /** Ends the program, so what runs it starts it again. Set by main.ts. */
  restart: () => void = () => {}

  private constructor(readonly config: Config, readonly sql: Sql, readonly vault: Vault) {
    this.settings = new SettingsStore(vault)
    this.jobs = new Jobs(sql, (source, err) => this.report(source, err))
    this.ext = new ExtensionHost(this)
    this.images = new Images(sql, join(config.dataDir, 'images'))
    this.uploads = new Uploads(sql, join(config.dataDir, 'uploads'))
    this.notices = new Notices(this)
    this.devices = new Devices(this)
    this.stats = new Stats(sql)
    this.mailIn = new MailIn(this)
    this.spam = new Spam(this)
    this.previews = new Previews(this)
    this.engines = new Engines(this)
    this.themes = new Themes(this)
    this.blocks = new BlockTypes(this)
    this.marketplace = new Marketplace(this)
    this.backups = new Backups(config)
    this.updates = new Updates(this)
    const own: Record<string, JobHandler> = {
      mail: (mail: Mail) => sendMail(this.settings.all, mail),
      notices: (data) => this.notices.mail(data),
      'message-mail': (data) => this.notices.mailMessage(data),
      push: (data) => this.notices.push(data),
      'message-push': (data) => this.notices.pushMessage(data),
      'link-preview': (data) => this.previews.load(data),
    }
    this.jobs.handler = (name) => own[name] ?? this.ext.job(name)
    this.jobs.schedules = () => [{ name: 'clean-up', minutes: 60, run: async () => {
      await cleanUp(sql)
      await this.uploads.cleanUp()
      await cleanTags(sql)
      await cleanConversations(sql)
    } }, { name: 'marketplace', minutes: 24 * 60, run: () => this.marketplace.check() },
    { name: 'summaries', minutes: 60, run: () => sendSummaries(this) },
    { name: 'levels', minutes: 60, run: () => levelsJob(this) },
    { name: 'statistics', minutes: 10, run: () => this.stats.save() },
    ...(this.engines.on ? [{ name: 'index-now', minutes: 10, run: () => this.engines.tell() }] : []),
    ...(mailInReady(this.settings.all) ? [{ name: 'mail-in', minutes: 1, run: () => this.mailIn.check() }] : []),
    ...(this.settings.all.checkVersion ? [{ name: 'version', minutes: 24 * 60, run: () => this.updates.check() }] : []),
    ...(this.settings.all.dailyBackup ? [{ name: 'backup', minutes: 24 * 60, run: () => this.dailyBackup() }] : []), ...this.ext.schedules()]
  }

  /** Updates the database and loads everything. Call jobs.start() when the forum should also do background work. */
  static async open(config: Config): Promise<Forum> {
    const sql = connect(config.databaseUrl)
    try {
      const backups = new Backups(config)
      // First, because it also brings the key that the vault opens with.
      const restored = await backups.finishRestore(sql)
      const vault = await openVault(config.dataDir)
      const migrations = fileURLToPath(new URL('../../migrations', import.meta.url))
      if (!config.skipBackup && (await needsUpdate(sql, migrations))) {
        const [last] = await sql<{ value: string }[]>`SELECT value FROM settings WHERE key = 'lastVersion'`
        const file = await backups.create(sql, 'upgrade', last?.value || 'older').catch((err) => {
          throw new Error(`The backup before the upgrade failed, so nothing was changed. ${err instanceof Error ? err.message : err} Set SKIP_BACKUP=true to upgrade without one.`, { cause: err })
        })
        console.log(`Backup before the upgrade: ${file}`)
      }
      const applied = await migrate(sql, migrations)
      if (applied.length) console.log(`Database updated: ${applied.join(', ')}`)
      const forum = new Forum(config, sql, vault)
      addLanguages(readLanguages(join(config.dataDir, 'languages')))
      await forum.settings.load(sql)
      await forum.permissions.load(sql)
      await forum.themes.load()
      await forum.ext.start()
      if (forum.settings.all.lastVersion !== version) await forum.settings.save(sql, { lastVersion: version })
      if (restored) await forum.#tellRestored(restored)
      return forum
    } catch (err) {
      await sql.end({ timeout: 1 })
      throw err
    }
  }

  async close() {
    await this.jobs.stop()
    await this.stats.save().catch((err) => this.report('statistics', err))
    await this.ext.stop()
    await this.sql.end({ timeout: 5 })
  }

  async #tellRestored({ file, problems, failed }: { file: string; problems: string[]; failed: boolean }) {
    for (const problem of problems) this.report('restore', new Error(problem))
    console.log(failed ? `Restoring ${file} failed. Nothing was changed.` : `Restored ${file}`)
    await this.tellAdmins(failed ? t('The backup was not restored, and nothing was changed: {reason}', { reason: problems[0]! })
      : problems.length ? t('The backup is restored, except: {problems}', { problems: problems.join('. ') }) : t('The backup is restored'), '/admin/system')
  }

  async dailyBackup() {
    try {
      await this.backups.create(this.sql, 'daily')
    } catch (err) {
      await this.tellAdmins(t('Today’s backup failed: {reason}', { reason: err instanceof Error ? err.message : String(err) }), '/admin/system')
      throw err
    }
  }

  async tellAdmins(text: string, path: string) {
    await this.notices.added(await this.sql`
      INSERT INTO notifications (user_id, kind, text, path)
      SELECT ug.user_id, 'extension', ${text.slice(0, 300)}, ${path} FROM user_groups ug JOIN groups g ON g.id = ug.group_id WHERE g.system = 'admins'
      RETURNING id, user_id AS "userId"`)
  }

  /** What a member may do, when they aren't on a page now. */
  async whoIs(userId: string) {
    const user = await findPerson(this.sql, userId)
    return user && whoOf(this.permissions, user)
  }

  log(source: string, message: string) {
    return this.sql`INSERT INTO log (source, message) VALUES (${source}, ${message.slice(0, 2000)})`.catch(console.error)
  }
  report(source: string, err: unknown) {
    console.error(`[${source}]`, err)
    void this.log(source, err instanceof Error ? err.message : String(err))
  }

  mail = (mail: Mail) => this.jobs.add(this.sql, 'mail', mail)

  /** Followers and extensions hear about a post when everyone can see it, which may be after a moderator approved it. */
  async announce(topic: q.Topic, post: q.Post) {
    if (topic.state !== 'shown' || post.state !== 'shown') return
    this.live.topic(topic.id)
    this.engines.changed(topic)
    this.ext.emit(post.number === 1 ? 'topic.created' : 'reply.created', { topic, post })
    // Nothing that goes wrong here may look as if the post wasn't saved.
    await this.notices.written(topic, post).catch((err) => this.report('notifications', err))
    await this.previews.want(post.body).catch((err) => this.report('link previews', err))
  }

  async createTopic(input: Parameters<typeof q.createTopic>[1]) {
    const topic = await q.createTopic(this.sql, input)
    const post = await q.findFirstPost(this.sql, topic.id)
    await this.announce(topic, post!)
    return topic
  }

  async createReply(input: Parameters<typeof q.createReply>[1]) {
    const post = await q.createReply(this.sql, input)
    const topic = post && (await q.findTopic(this.sql, post.topicId))
    if (topic) await this.announce(topic, post)
    return post
  }

  async editPost(editorId: string, old: q.Post, next: { title: string | null; body: string; tags?: string[] }) {
    if (!(await q.editPost(this.sql, editorId, old, next))) return
    const [topic, post] = [await q.findTopic(this.sql, old.topicId), await q.findPost(this.sql, old.id)]
    if (!topic || !post || topic.state !== 'shown' || post.state !== 'shown') return
    this.engines.changed(topic)
    this.ext.emit('post.edited', { topic, post })
    await this.notices.written(topic, post, old.body).catch((err) => this.report('notifications', err))
    await this.previews.want(post.body).catch((err) => this.report('link previews', err))
  }

  async memberJoined(id: string) {
    const member = await findMember(this.sql, { id })
    if (member) this.ext.emit('member.joined', { member })
  }

  /** Creates the first admin and a section. False when someone was there first. */
  async setUp(input: { name: string; username: string; email: string; password: string }): Promise<string | null> {
    const id = await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(7340002)`
      const db: Db = tx
      if ((await db`SELECT 1 FROM users LIMIT 1`).length) return null
      const id = (await createUser(db, { ...input, confirmed: true }))!
      await db`INSERT INTO user_groups (user_id, group_id) SELECT ${id}, id FROM groups WHERE system = 'admins'`
      await db`INSERT INTO sections (slug, name, description)
        VALUES ('general', ${t('General')}, ${t('Anything that has no other place.')})`
      return id
    })
    if (!id) return null
    await this.settings.save(this.sql, { name: input.name, language: language(), guideDone: false })
    await this.permissions.load(this.sql)
    return id
  }
}
