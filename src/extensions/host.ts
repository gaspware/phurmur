import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { html, raw } from 'hono/html'
import { ownAreas, readLayout, type Layout } from '../blocks/layout.ts'
import { checkBlock, type BlockInfo, type Option } from '../blocks/types.ts'
import type { Forum } from '../core/forum.ts'
import { formatDate, inLanguage, language, readLanguages, translator, type Texts } from '../core/i18n.ts'
import { excerpt, firstImage, renderMarkdown } from '../core/markdown.ts'
import { corePermissions, type PermissionDef } from '../core/permissions.ts'
import { connect, type Sql } from '../db/client.ts'
import { migrate } from '../db/migrate.ts'
import * as q from '../forum/queries.ts'
import { findMember, membersOf } from '../members/queries.ts'
import { checkPost } from '../moderation/check.ts'
import type { FromMarketplace, Origin } from '../marketplace/marketplace.ts'
import { log as logModeration } from '../moderation/queries.ts'
import type { BlockContext, CheckResult, Events, ExtensionApi, Html, Member, RouteRequest, RouteResult, Section, Setup, SlotContext, Slots, TopicPage } from './api.ts'
import { personHtml } from '../web/parts.tsx'
import { parseManifest, type Capability, type Manifest } from './manifest.ts'
import { unpack } from './package.ts'
import { createSpaces } from './spaces.ts'

type Row = {
  id: string; version: string; folder: string | null; enabled: boolean
  approved: { capabilities: string[]; hosts: string[] }; settings: Record<string, unknown>; error: string | null
} & FromMarketplace
type SlotDef = { prepare?: (items: any[], ctx: SlotContext) => unknown; render: (item: any, ctx: SlotContext, prepared: any) => Html | Promise<Html> }
type Route = { method: string; parts: string[]; handle: (request: RouteRequest) => RouteResult | Promise<RouteResult> }
type BlockDef = BlockInfo & { render: (data: Record<string, any>, context: BlockContext) => Html | Promise<Html> }
type RunningBlock = { extension: string; def: BlockDef; render: (data: Record<string, any>, context: BlockContext) => Promise<unknown> }

type Loaded = {
  manifest: Manifest
  dir: string
  assets: string
  events: { event: string; run: (data: any) => unknown }[]
  slots: { slot: string; def: SlotDef }[]
  blocks: BlockDef[]
  memberData: Parameters<ExtensionApi['memberData']>[0][]
  postHtml: ((html: string, post: q.Post) => string | Promise<string>)[]
  checks: ((post: any) => CheckResult | Promise<CheckResult>)[]
  permissions: PermissionDef[]
  routes: Route[]
  links: Parameters<ExtensionApi['link']>[0][]
  home?: { label: string; path: string }
  frontPages: Parameters<ExtensionApi['frontPage']>[0][]
  layouts: (Omit<Parameters<ExtensionApi['layout']>[0], 'blocks'> & { blocks: Layout })[]
  answers: Parameters<ExtensionApi['answer']>[0][]
  topicPages: Parameters<ExtensionApi['topicPage']>[0][]
  jobs: Map<string, (data: any) => unknown>
  schedules: { name: string; minutes: number; run: () => unknown }[]
  stop: (() => unknown)[]
  languages: Map<string, Texts>
  sql?: Sql
}

export type Installed = {
  manifest: Manifest; bundled: boolean; enabled: boolean; running: boolean
  error: string | null; settings: Record<string, unknown>
} & FromMarketplace

const bundledDir = fileURLToPath(new URL('../../extensions/', import.meta.url))
const schemaOf = (id: string) => `ext_${id.replaceAll('-', '_')}`
const permissionId = (extension: string, id: string) => `${extension}:${id}`
const idOfPage = /^[a-z][a-z0-9-]{0,40}$/
const splitPath = (path: string) => path.split('/').filter(Boolean)
/** Callers can have more, such as the email address, which is not for extensions. */
const plain = ({ id, username, createdAt, avatar }: Member): Member => ({ id, username, createdAt, avatar })
const shown = <T extends { state: q.State }>(x: T | null) => (x?.state === 'shown' ? x : null)

/** A block with its texts in the language of whoever looks. */
const blockInWords = (def: BlockDef, t: (text: string) => string): BlockDef => {
  const options = (list: Option[]) => list.map((o): Option => (typeof o === 'string' ? { value: o, label: t(o) } : { ...o, label: t(o.label) }))
  const { fields, variants, ...rest } = def.schema ?? {}
  return {
    ...def, name: t(def.name), description: def.description && t(def.description), category: def.category && t(def.category),
    schema: {
      ...rest,
      fields: fields?.map((f) => ({
        ...f, label: t(f.label), help: f.help && t(f.help), options: f.options && options(f.options),
        default: typeof f.default === 'string' && ['text', 'textarea'].includes(f.type) ? t(f.default) : f.default,
      })),
      variants: variants?.map((v) => ({ ...v, label: t(v.label), options: options(v.options) })),
    },
  }
}

export class ExtensionHost {
  #loaded: Loaded[] = []
  #queue: Promise<unknown> = Promise.resolve()
  constructor(private forum: Forum) {}

  /** One change at a time, also when two admins click together. */
  #turn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work)
    this.#queue = run.catch(() => {})
    return run
  }

  get #root() {
    return join(this.forum.config.dataDir, 'extensions')
  }
  #dir = (row: { id: string; folder: string | null }) => (row.folder ? join(this.#root, row.folder) : join(bundledDir, row.id))

  async #rows(): Promise<Row[]> {
    return this.forum.sql<Row[]>`SELECT * FROM extensions ORDER BY id`
  }

  async list(): Promise<Installed[]> {
    const rows = new Map((await this.#rows()).map((r) => [r.id, r]))
    const ids = new Set([...rows.keys(), ...(await readdir(bundledDir).catch(() => []))])
    const found: Installed[] = []
    for (const id of [...ids].sort()) {
      const row = rows.get(id)
      try {
        const dir = this.#dir(row ?? { id, folder: null })
        const manifest = this.#inWords(await this.#manifest(dir), dir)
        found.push({
          manifest, bundled: !row?.folder, enabled: row?.enabled ?? false, error: row?.error ?? null,
          running: this.#loaded.some((x) => x.manifest.id === id), settings: this.#settings(manifest, row?.settings ?? {}),
          source: row?.source ?? null, latest: row?.latest ?? null, withdrawn: row?.withdrawn ?? null,
        })
      } catch (err) {
        this.forum.report(`extension ${id}`, err)
      }
    }
    return found
  }

  /** The manifest with its texts in the language of whoever looks, also while the extension is off. */
  #inWords(manifest: Manifest, dir: string): Manifest {
    const { t } = translator(readLanguages(join(dir, 'languages')))
    return {
      ...manifest, name: t(manifest.name), description: t(manifest.description),
      settings: manifest.settings.map((f) => ({ ...f, label: t(f.label), help: f.help && t(f.help) })),
    }
  }

  #manifest = async (dir: string) => parseManifest(await readFile(join(dir, 'phurmur.json'), 'utf8'))

  #settings(manifest: Manifest, stored: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(manifest.settings.map((f) => {
      const empty = f.type === 'checkbox' ? false : f.type === 'number' ? 0 : f.type === 'select' ? f.options![0] : f.type === 'sections' ? [] : ''
      const value = stored[f.key]
      if (value === undefined) return [f.key, f.default ?? empty]
      return [f.key, f.type === 'secret' ? this.forum.vault.open(String(value)) : value]
    }))
  }

  // Turning on and off

  /** from says which package it must be, when it comes from a marketplace. */
  install = (zip: Uint8Array, from?: Origin) => this.#turn(async () => {
    const { manifest, folder } = await unpack(zip, this.#root, from)
    const { sql } = this.forum
    const [old] = await sql<Row[]>`SELECT * FROM extensions WHERE id = ${manifest.id}`
    const taken = !old?.folder && (await readdir(bundledDir).catch(() => [] as string[])).includes(manifest.id)
    if (taken) {
      await rm(join(this.#root, folder), { recursive: true, force: true })
      throw new Error(`“${manifest.id}” comes with Phurmur and can’t be replaced`)
    }
    await sql`INSERT INTO extensions (id, version, folder, source) VALUES (${manifest.id}, ${manifest.version}, ${folder}, ${from?.source ?? null})
      ON CONFLICT (id) DO UPDATE SET version = excluded.version, folder = excluded.folder, error = NULL,
        source = excluded.source, latest = NULL, withdrawn = NULL,
        -- The marketplace may have another author's extension under this id, so the admin looks at it first.
        enabled = extensions.enabled AND (excluded.source IS NULL OR excluded.source IS NOT DISTINCT FROM extensions.source)`
    await this.#reload()
    if (old?.folder) await rm(join(this.#root, old.folder), { recursive: true, force: true })
    return manifest
  })

  /** Turns an extension on. The admin has seen and agreed to what its manifest asks for. */
  enable = (id: string) => this.#turn(async () => {
    const { sql } = this.forum
    const [row] = await sql<Row[]>`SELECT * FROM extensions WHERE id = ${id}`
    const manifest = await this.#manifest(this.#dir(row ?? { id, folder: null }))
    const approved = { capabilities: manifest.capabilities, hosts: manifest.hosts }
    await sql`INSERT INTO extensions (id, version, enabled, approved)
      VALUES (${id}, ${manifest.version}, true, ${sql.json(approved)})
      ON CONFLICT (id) DO UPDATE SET enabled = true, approved = excluded.approved, error = NULL`
    await this.#reload()
  })

  disable = (id: string) => this.#turn(async () => {
    await this.forum.sql`UPDATE extensions SET enabled = false, error = NULL WHERE id = ${id}`
    await this.#reload()
  })

  /** Removes the extension together with everything it stored. */
  uninstall = (id: string) => this.#turn(async () => {
    const { sql } = this.forum
    const [row] = await sql<Row[]>`SELECT * FROM extensions WHERE id = ${id}`
    if (!row) return
    await sql`UPDATE extensions SET enabled = false WHERE id = ${id}`
    await this.#reload()
    await sql.begin(async (tx) => {
      await tx`DROP SCHEMA IF EXISTS ${tx(schemaOf(id))} CASCADE`
      await tx`DELETE FROM permissions WHERE starts_with(permission, ${permissionId(id, '')})`
      await tx`DELETE FROM jobs WHERE starts_with(name, ${`${id}:`})`
      await tx`DELETE FROM schedules WHERE starts_with(name, ${`${id}:`})`
      await tx`DELETE FROM extensions WHERE id = ${id}`
    })
    if (row.folder) await rm(join(this.#root, id), { recursive: true, force: true })
  })

  saveSettings = (id: string, values: Record<string, unknown>) => this.#turn(async () => {
    const { sql, vault } = this.forum
    const [row] = await sql<Row[]>`SELECT * FROM extensions WHERE id = ${id}`
    const manifest = await this.#manifest(this.#dir(row ?? { id, folder: null }))
    const stored = Object.fromEntries(manifest.settings.filter((f) => f.key in values).map((f) => [
      f.key, f.type === 'secret' ? vault.seal(String(values[f.key])) : values[f.key],
    ]))
    await sql`INSERT INTO extensions (id, version, settings) VALUES (${id}, ${manifest.version}, ${sql.json(stored as any)})
      ON CONFLICT (id) DO UPDATE SET settings = extensions.settings || excluded.settings`
    await this.#reload()
  })

  start = () => this.#turn(() => this.#reload())
  stop = () => this.#turn(() => this.#unload(this.#loaded.splice(0)))

  async #unload(list: Loaded[]) {
    for (const x of list) {
      for (const run of x.stop) {
        try {
          await run()
        } catch (err) {
          this.forum.report(`extension ${x.manifest.id}`, err)
        }
      }
      await x.sql?.end({ timeout: 5 })
    }
  }

  async #reload() {
    const { forum } = this
    const old = this.#loaded
    const next: Loaded[] = []
    // Stopped first, so no extension ever runs twice. Pages show without them for a moment.
    this.#loaded = []
    await this.#unload(old)
    for (const row of forum.config.safeMode ? [] : (await this.#rows()).filter((r) => r.enabled)) {
      const loading: { x?: Loaded; sql?: Sql } = {}
      try {
        next.push(await this.#load(row, loading))
        await forum.sql`UPDATE extensions SET error = NULL WHERE id = ${row.id} AND error IS NOT NULL`
      } catch (err) {
        if (loading.x) await this.#unload([loading.x])
        else await loading.sql?.end({ timeout: 1 })
        const message = err instanceof Error ? err.message : String(err)
        await forum.sql`UPDATE extensions SET error = ${message} WHERE id = ${row.id}`
        forum.report(`extension ${row.id}`, err)
      }
    }
    this.#loaded = next
    forum.permissions.defs = new Map([...corePermissions, ...next.flatMap((x) => x.permissions)].map((p) => [p.id, p]))
  }

  async #load(row: Row, partial: { x?: Loaded; sql?: Sql }): Promise<Loaded> {
    const { forum } = this
    const dir = this.#dir(row)
    const manifest = await this.#manifest(dir)
    if (manifest.id !== row.id) throw new Error(`phurmur.json says “${manifest.id}”, but the extension is “${row.id}”`)
    const isNew = (wanted: string[], had: string[]) => wanted.some((w) => !had.includes(w))
    if (isNew(manifest.capabilities, row.approved.capabilities) || isNew(manifest.hosts, row.approved.hosts)) {
      throw new Error('This version asks for more than before. Look at the list and turn it on again.')
    }
    if (manifest.capabilities.includes('database')) {
      const schema = schemaOf(row.id)
      await migrate(forum.sql, join(dir, 'migrations'), schema)
      partial.sql = connect(forum.config.databaseUrl, { max: 3, connection: { search_path: `${schema}, public` } })
    }
    const x: Loaded = {
      manifest, dir, assets: `/x-assets/${row.id}/${row.folder?.split('/')[1] ?? manifest.version}/`, sql: partial.sql,
      events: [], slots: [], blocks: [], postHtml: [], checks: [], memberData: [], permissions: [], routes: [], links: [], frontPages: [], layouts: [], answers: [], topicPages: [], jobs: new Map(), schedules: [], stop: [], languages: readLanguages(join(dir, 'languages')),
    }
    partial.x = x
    const module = (await import(pathToFileURL(join(dir, manifest.entry)).href)) as { default?: Setup }
    if (typeof module.default !== 'function') throw new Error(`${manifest.entry} has no default function`)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Starting took longer than 10 seconds')), 10_000)
    })
    const { default: setup } = module
    // Inside an async function, so an error thrown straight away still clears the timer.
    const start = (async () => setup(this.#api(x, this.#settings(manifest, row.settings))))()
    await Promise.race([start, late]).finally(() => clearTimeout(timer))
    return x
  }

  #api(x: Loaded, settings: Record<string, unknown>): ExtensionApi {
    const { forum } = this
    const { id } = x.manifest
    const need = (capability: Capability) => {
      if (!x.manifest.capabilities.includes(capability)) throw new Error(`Add "${capability}" to capabilities in phurmur.json to use this`)
    }
    const words = translator(x.languages)
    /** Extensions can give a function, which then runs in the language of the member it is for. */
    const inTheirs = async <T,>(memberId: string, make: T | (() => T)): Promise<T> => {
      if (typeof make !== 'function') return make
      const [row] = await forum.sql<{ language: string | null }[]>`SELECT language FROM users WHERE id = ${memberId}`
      return inLanguage(row?.language, make as () => T)
    }
    return {
      id,
      version: x.manifest.version,
      html,
      t: words.t,
      tn: words.tn,
      date: formatDate,
      get language() {
        return language()
      },
      setting: (key) => {
        if (!(key in settings)) throw new Error(`phurmur.json has no setting "${key}"`)
        return settings[key]
      },
      log: (message) => void forum.log(`extension ${id}`, String(message)),
      onStop: (run) => void x.stop.push(run),
      on: (event, run) => void x.events.push({ event, run }),
      slot: (slot, def) => void x.slots.push({ slot, def: def as SlotDef }),
      block: (def) => {
        checkBlock(def)
        if (forum.blocks.core(`${id}-${def.slug}`) || x.blocks.some((b) => b.slug === def.slug)) throw new Error(`Block "${def.slug}" is taken`)
        x.blocks.push(def)
      },
      markdown: (text) => raw(renderMarkdown(String(text))),
      raw: (finished) => raw(String(finished)),
      postHtml: (change) => void x.postHtml.push(change),
      checkPost: (check) => void x.checks.push(check),
      memberData: (def) => void x.memberData.push(def),
      permission: (def) => {
        if (!/^[a-z][a-z0-9.-]{0,40}$/.test(def.id)) throw new Error(`"${def.id}" is not a valid permission id`)
        x.permissions.push({
          id: permissionId(id, def.id), get label() {
            return words.t(def.label)
          }, scope: def.scope ?? 'forum', defaults: def.defaults ?? [],
        })
      },
      route: (method, path, handle) => {
        need('pages')
        x.routes.push({ method, parts: splitPath(path), handle })
      },
      url: (path) => `/x/${id}/${splitPath(path).join('/')}`,
      frontPage: (def) => {
        need('pages')
        if (!idOfPage.test(def.id) || x.frontPages.some((p) => p.id === def.id)) throw new Error(`"${def.id}" is taken, or not a valid id for a front page`)
        x.frontPages.push(def)
      },
      layout: (def) => {
        need('pages')
        if (!idOfPage.test(def.id) || x.layouts.some((l) => l.id === def.id)) throw new Error(`"${def.id}" is taken, or not a valid id for a layout`)
        x.layouts.push({ ...def, blocks: readLayout(def.blocks, ownAreas) })
      },
      topicPage: (def) => {
        need('pages')
        x.topicPages.push(def)
      },
      answer: (find) => void x.answers.push(find),
      link: (def) => {
        need('pages')
        x.links.push(def)
      },
      person: (who) => personHtml(who.username ?? who.author ?? null, who.avatar) as Html,
      summary: (text, length = 200) => ({ text: excerpt(text, length), image: firstImage(text) }),
      topics: {
        get: async (topicId) => shown(await q.findTopic(forum.sql, topicId)),
        newest: ({ sectionId, sectionIds, memberId, pinned, limit = 20, offset = 0 } = {}) => q.findTopics(forum.sql, {
          sections: sectionId ? [sectionId] : sectionIds, authorId: memberId, pinned, limit: Math.min(limit, 100), offset,
        }),
        list: async (ids) => {
          const found = new Map((await q.findTopics(forum.sql, { ids, limit: ids.length })).map((topic) => [topic.id, topic]))
          return ids.flatMap((topicId) => found.get(topicId) ?? [])
        },
        url: (topic, number) => (number ? q.postPath(topic, number) : q.topicPath(topic)),
        create: async ({ memberId, ...input }) => {
          need('content.write')
          return forum.createTopic({ ...input, authorId: memberId })
        },
      },
      posts: {
        get: async (postId) => {
          const post = shown(await q.findPost(forum.sql, postId))
          return post && shown(await q.findTopic(forum.sql, post.topicId)) && post
        },
        first: async (topicIds) => new Map((await q.openingPosts(forum.sql, topicIds)).map((post) => [post.topicId, post])),
        reply: async ({ memberId, ...input }) => {
          need('content.write')
          return forum.createReply({ ...input, authorId: memberId })
        },
        // An empty postId: it isn't a new post that counts towards the limits, and it isn't one that exists.
        check: ({ sectionId, memberId, text }) => checkPost(forum, { sectionId, memberId, title: null, body: text, postId: '' }),
        moderated: async ({ post, memberId, what }) => {
          const topic = await q.findTopic(forum.sql, post.topicId)
          if (!topic) return
          await logModeration(forum.sql, {
            actorId: memberId, action: 'extension', subject: topic.title, detail: `${x.manifest.name}: ${what}`.slice(0, 500),
            sectionId: topic.sectionId, topicId: topic.id, postId: post.id, userId: post.authorId,
          })
        },
      },
      sections: { list: async () => q.listSections(forum.sql) },
      get spaces() {
        need('spaces')
        return {
          ...createSpaces(forum, id),
          home: (def: { label: string; path: string }) => void (x.home = def),
          url: (section: Section) => `/s/${section.slug}`,
        }
      },
      members: {
        get: (memberId) => findMember(forum.sql, { id: memberId }),
        find: (username) => findMember(forum.sql, { username }),
        who: (permission, sectionId) => {
          const name = this.permissionName(id, permission)
          return membersOf(forum.sql, forum.permissions.groupsIn(sectionId).filter((g) => forum.permissions.groupCan(g, name, sectionId)))
        },
        can: async (memberId, permission, sectionId) => {
          const rows = await forum.sql<{ group: string | null }[]>`
            SELECT x.group_id AS group FROM users u LEFT JOIN user_groups x ON x.user_id = u.id WHERE u.id = ${memberId} AND u.email_confirmed_at IS NOT NULL
              AND (${permission === 'section.view'} OR u.suspended_until IS NULL OR u.suspended_until < now())`
          const groups = rows.flatMap((r) => r.group ?? [])
          return rows.length > 0 && forum.permissions.can(forum.permissions.groupsOf(groups), this.permissionName(id, permission), sectionId)
        },
        mail: async (memberId, message) => {
          need('mail')
          const { subject, text } = await inTheirs(memberId, message)
          const [row] = await forum.sql<{ email: string }[]>`
            SELECT email FROM users WHERE id = ${memberId} AND email_confirmed_at IS NOT NULL`
          if (row) await forum.mail({ to: row.email, subject, text })
        },
      },
      notify: async (memberId, message) => {
        need('notifications')
        const { text, path } = await inTheirs(memberId, message)
        if (!/^\/(?![/\\])/.test(path)) throw new Error('The path must start with one /')
        await forum.notices.added(await forum.sql`INSERT INTO notifications (user_id, kind, extension, text, path)
          SELECT id, 'extension', ${id}, ${String(text).slice(0, 300)}, ${path} FROM users WHERE id = ${memberId} RETURNING id, user_id AS "userId"`)
      },
      get sql() {
        need('database')
        return x.sql!
      },
      jobs: {
        define: (name, run) => {
          need('jobs')
          x.jobs.set(`${id}:${name}`, run)
        },
        add: async (name, data, runAt) => {
          need('jobs')
          await forum.jobs.add(forum.sql, `${id}:${name}`, data, runAt)
        },
        every: (minutes, name, run) => {
          need('jobs')
          x.schedules.push({ name: `${id}:${name}`, minutes: Math.max(1, minutes), run })
        },
      },
      fetch: async (url, init) => {
        need('http')
        const target = new URL(url)
        if (target.protocol !== 'https:' || target.port || !x.manifest.hosts.includes(target.hostname)) {
          throw new Error(`Add ${target.hostname} to hosts in phurmur.json, and use https`)
        }
        // A redirect could lead to a host the admin never agreed to.
        return fetch(target, { signal: AbortSignal.timeout(30_000), ...init, redirect: 'error' })
      },
    }
  }

  // Used by the forum. A failing extension is logged and skipped.

  async #each<T>(list: { x: Loaded; run: () => T | Promise<T> }[]): Promise<T[]> {
    const results: T[] = []
    for (const { x, run } of list) {
      try {
        results.push(await run())
      } catch (err) {
        this.forum.report(`extension ${x.manifest.id}`, err)
      }
    }
    return results
  }

  /** Tells extensions what happened, without making the visitor wait for them. */
  emit<E extends keyof Events>(event: E, data: Events[E]) {
    void this.#each(this.#loaded.flatMap((x) => x.events.filter((e) => e.event === event).map((e) => ({ x, run: () => e.run(data) }))))
  }

  /** What extensions add to a place on the page: for each item, a list of HTML pieces. */
  async slot<S extends keyof Slots>(slot: S, items: Slots[S][], context: (extension: string) => SlotContext): Promise<unknown[][]> {
    const out: unknown[][] = items.map(() => [])
    await this.#each(this.#loaded.flatMap((x) => x.slots.filter((s) => s.slot === slot).map(({ def }) => ({
      x,
      run: async () => {
        const ctx = context(x.manifest.id)
        const prepared = await def.prepare?.(items, ctx)
        const pieces = await Promise.all(items.map(async (item) => {
          const piece = await def.render(item, ctx, prepared)
          // Text is escaped here; the result of html`...` already is.
          return piece == null || piece === false || piece === '' ? null : await html`${piece}`
        }))
        pieces.forEach((piece, i) => piece && out[i]!.push(piece))
      },
    }))))
    return out
  }

  /** The blocks extensions add, by the name layouts use. */
  get blocks() {
    return new Map<string, RunningBlock>(this.#loaded.flatMap((x) => x.blocks.map((def) => [`${x.manifest.id}-${def.slug}`, {
      extension: x.manifest.id, def: blockInWords(def, translator(x.languages).t),
      render: async (data: Record<string, any>, context: BlockContext) => {
        const piece = await def.render(data, context)
        return piece == null || piece === false || piece === '' ? null : await html`${piece}`
      },
    }] as const)))
  }

  async postHtml(html: string, post: q.Post): Promise<string> {
    for (const x of this.#loaded) for (const change of x.postHtml) {
      const [changed] = await this.#each([{ x, run: () => change(html, post) }])
      if (typeof changed === 'string') html = changed
    }
    return html
  }

  /** The first reason an extension has to refuse a post, and the first to let a moderator look at it. */
  async checkPost(post: { memberId: string; sectionId: string; title: string | null; body: string; postId: string | null }): Promise<{ problem?: string; hold?: string }> {
    const answers = await this.#each(this.#loaded.flatMap((x) => x.checks.map((check) => ({ x, run: () => check(post) }))))
    return {
      problem: answers.find((a): a is string => typeof a === 'string' && a !== ''),
      hold: answers.find((a): a is { hold: string } => typeof a === 'object' && !!a && typeof a.hold === 'string')?.hold,
    }
  }

  /** What the running extensions keep about a member, by extension. */
  async exportMember(who: Member): Promise<Record<string, unknown>> {
    const member = plain(who)
    const found: Record<string, unknown> = {}
    await this.#each(this.#loaded.flatMap((x) => x.memberData.map(({ export: get }) => ({
      x, run: async () => {
        const data = await get?.(member)
        if (data !== undefined) found[x.manifest.id] = data
      },
    }))))
    return found
  }
  removeMember = (who: Member) => this.#each(this.#loaded.flatMap((x) => x.memberData.map(({ remove }) => ({ x, run: async () => void (await remove?.(plain(who))) }))))

  /** A permission name as an extension writes it: its own come first. */
  permissionName = (extension: string, name: string) => {
    const own = permissionId(extension, name)
    return this.forum.permissions.defs.has(own) ? own : name
  }

  /** The pages extensions added to a menu, for whoever looks. */
  links = (place: 'admin' | 'moderation' | 'menu', can: (permission: string, sectionId?: string) => boolean) => this.#loaded.flatMap((x) => x.links
    .filter((l) => {
      if (l.place !== place) return false
      const name = l.permission && this.permissionName(x.manifest.id, l.permission)
      return !name || can(name) || this.forum.permissions.sections.some((section) => can(name, section))
    })
    .map((l) => ({ extension: x.manifest.id, href: `/x/${x.manifest.id}/${splitPath(l.path).join('/')}`, label: translator(x.languages).t(l.label) })))

  /** Where the sections of an extension are listed, for the links at the top of each. */
  spaceHome(id: string) {
    const x = this.#loaded.find((x) => x.manifest.id === id)
    return x?.home ? { home: `/x/${id}/${splitPath(x.home.path).join('/')}`, label: translator(x.languages).t(x.home.label) } : null
  }

  /** What the admin can choose as the front page, by the value of the setting. */
  get frontPages() {
    return new Map<string, { extension: string; from: string; name: string; description?: string; render: Loaded['frontPages'][0]['render']; layout?: string }>(this.#loaded.flatMap((x) => x.frontPages.map((def) => {
      const { t } = translator(x.languages)
      return [`${x.manifest.id}:${def.id}`, { extension: x.manifest.id, from: t(x.manifest.name), name: t(def.name), description: def.description && t(def.description), render: def.render, layout: def.layout && `${x.manifest.id}:${def.layout}` }] as const
    })))
  }

  /** The pages of extensions that can be arranged under Layout, by <extension>:<id>. */
  get layouts() {
    return new Map<string, { extension: string; from: string; name: string; layout: Layout; example: () => Promise<string | null> }>(this.#loaded.flatMap((x) => x.layouts.map((def) => {
      const { t } = translator(x.languages)
      const id = `${x.manifest.id}:${def.id}`
      const front = x.frontPages.find((p) => p.layout === def.id)
      // Its own blocks go by their slug there, because it may not know its id.
      const named = (layout: Layout): Layout => Object.fromEntries(Object.entries(layout).map(([area, list]) =>
        [area, list.map((b) => ({ ...b, type: x.blocks.some((o) => o.slug === b.type) ? `${x.manifest.id}-${b.type}` : b.type, slots: named(b.slots) }))]))
      return [id, {
        extension: x.manifest.id, from: t(x.manifest.name), name: t(def.name), layout: named(def.blocks),
        example: async () => {
          if (front) return `/?front=${x.manifest.id}:${front.id}`
          return (await this.#each([{ x, run: () => def.example?.() ?? null }]))[0] ?? null
        },
      }] as const
    })))
  }

  /** The id of the post that answers a topic, when an extension knows. */
  async answerTo(topic: q.Topic): Promise<string | null> {
    const found = await this.#each(this.#loaded.flatMap((x) => x.answers.map((find) => ({ x, run: async () => (await find(topic)) ?? null }))))
    return found.find((id) => !!id) ?? null
  }

  /** The extension that shows the topics of this section in its own way. */
  topicPage(sectionId: string) {
    for (const x of this.#loaded) for (const def of x.topicPages) {
      try {
        if (!def.section(sectionId)) continue
      } catch (err) {
        this.forum.report(`extension ${x.manifest.id}`, err)
        continue
      }
      const { t } = translator(x.languages)
      return {
        extension: x.manifest.id, blocks: !!def.blocks, layout: def.layout && `${x.manifest.id}:${def.layout}`, write: def.words?.write && t(def.words.write), publish: def.words?.publish && t(def.words.publish),
        /** Null when it has nothing to show, or fails. */
        render: async (page: TopicPage) => (await this.#each([{ x, run: async () => {
          const piece = await def.render(page)
          return piece == null || piece === false || piece === '' ? null : await html`${piece}`
        } }]))[0] ?? null,
      }
    }
    return null
  }

  findRoute(method: string, id: string, path: string) {
    const parts = splitPath(path)
    for (const route of this.#loaded.find((x) => x.manifest.id === id)?.routes ?? []) {
      if (route.method !== method || route.parts.length !== parts.length) continue
      if (!route.parts.every((p, i) => p.startsWith(':') || p === parts[i])) continue
      const params = Object.fromEntries(route.parts.flatMap((p, i) => (p.startsWith(':') ? [[p.slice(1), parts[i]!]] : [])))
      return { handle: route.handle, params }
    }
    return null
  }

  job = (name: string) => this.#loaded.map((x) => x.jobs.get(name)).find(Boolean)
  schedules = () => this.#loaded.flatMap((x) => x.schedules)

  get styles() {
    return this.#loaded.flatMap((x) => x.manifest.styles.map((s) => x.assets + s))
  }
  get scripts() {
    return this.#loaded.flatMap((x) => x.manifest.scripts.map((s) => x.assets + s))
  }

  /** The file behind an address under /x-assets/, only from the assets folder of a running extension. */
  assetFile(path: string): string | null {
    const x = this.#loaded.find((x) => path.startsWith(x.assets))
    const name = x && path.slice(x.assets.length)
    return name && /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(name) ? join(x.dir, 'assets', name) : null
  }
}
