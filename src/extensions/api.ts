import type { html } from 'hono/html'
import type { BlockInfo } from '../blocks/types.ts'
import type { Sql } from '../db/client.ts'
import type { Post, Section, Topic } from '../forum/queries.ts'

/** What extensions are written against. Documented in docs/EXTENSIONS.md. */
export const API_VERSION = 1

export type { Post, Section, Topic }
export type Member = {
  id: string; username: string; createdAt: Date
  /** The address of the member's picture. */
  avatar: string | null
}
type Awaitable<T> = T | Promise<T>
type InTheirLanguage<T> = T | (() => T)
/** The result of html`...`, or text that will be escaped. False, null and undefined show nothing. */
export type Html = ReturnType<typeof html> | string | false | null | undefined

/** A message for the member, or a reason only moderators see. */
export type CheckResult = string | { hold: string } | null | undefined | void

export type Events = {
  'topic.created': { topic: Topic; post: Post }
  'reply.created': { topic: Topic; post: Post }
  /** Someone changed the text or the title. */
  'post.edited': { topic: Topic; post: Post }
  'member.joined': { member: Member }
}

export type Slots = {
  /** Under the title of a topic. */
  'topic.header': Topic
  /** After the title of a topic in lists. Meant for something short. */
  'topic.row': Topic
  /** Under the name and description of a section. */
  'section.header': Section
  /** Next to the name of who wrote a post. Meant for something short. */
  'post.author': Post
  /** Under the text of a post. */
  'post.footer': Post
  /** Next to the date of a post. Meant for small buttons. */
  'post.actions': Post
  /** On a member's profile. */
  profile: Member
}

export type SpaceRole = 'member' | 'leader'
/** A section that an extension made, and how busy it is. */
export type Space = Section & { view: 'everyone' | 'people'; people: number; topics: number; lastPostAt: Date | null }

/** The person looking at the page. */
export type Viewer = {
  member: Member | null
  /** Whether it is an admin, who can do everything. */
  admin: boolean
  /** Takes a permission of this extension or of Phurmur. */
  can: (permission: string, sectionId?: string) => boolean
}

export type SlotContext = Viewer & { topic: Topic | null }

/** What a block knows about the page it is on. */
export type BlockContext = SlotContext & {
  /** home, section, topic, profile, own (the admin's own pages), <extension>:<id> for the layout of an extension, or other. */
  page: string
  section: Section | null
  /** The query of the address, such as page. */
  query: Record<string, string>
  /** The blocks of this extension on the page, by the slug of each, so one can leave out what another shows. */
  blocks: { slug: string; data: Record<string, any> }[]
  /** The finished blocks inside this one, by slot. Put them into html`...` as they are. */
  slots: Record<string, unknown[]>
}
export type { BlockInfo }

export type RouteRequest = Viewer & {
  params: Record<string, string>
  query: Record<string, string>
  form: Record<string, string>
}

export type RouteResult =
  /** With menu, the page belongs to the admin pages (only admins get it) or to those for moderators (check the permission yourself). */
  | { title: string; body: Html; status?: number; menu?: 'admin' | 'moderation'; /** The id of a layout of this extension, whose blocks go around the body. */ layout?: string; meta?: PageMeta }
  | { redirect: string }
  | { json: unknown; status?: number }
  /** Shows the ordinary "page not found". */
  | null

/** A block as in a theme. type is the slug of one of the extension's own blocks, or the name of any other. What is left out gets its default. */
export type StartBlock = { type: string; data?: Record<string, string | number | boolean>; variants?: Record<string, string>; show?: 'all' | 'guests' | 'members'; slots?: Record<string, StartBlock[]> }

/** A topic that an extension shows in its own way. The pieces are finished HTML, for html`...`. */
export type TopicPage = SlotContext & {
  topic: Topic; post: Post; section: Section
  /** The text of the post, changed by postHtml. */
  body: Html
  tags: Html
  /** What extensions show below the post, and the buttons to edit, quote, save and so on. */
  tools: Html
}

/** What search engines and the previews other sites make of a link get to know about a page. */
export type PageMeta = {
  /** One or two sentences. */
  description?: string
  /** The address of a picture on this forum, such as from summary. */
  image?: string | null
  /** The one address of the page, when it can be reached through several: url(...) with the part of the query that matters. */
  path?: string
}

/** With a title, it is shown above the body. Null shows the forum's own front page instead. */
export type FrontPageResult = { title?: string; body: Html } | { redirect: string } | null

export type ExtensionApi = {
  readonly id: string
  readonly version: string
  /** Builds HTML and escapes every value put into it. */
  html: typeof html
  /** HTML that is finished, such as the body in topicPage after you changed it. It is not escaped or cleaned. */
  raw: (finished: string) => Html
  /**
   * A text in the language of whoever it is for, from languages/<code>.json in the extension. {name} is filled in from the values.
   * Names, labels and descriptions in phurmur.json, permissions and blocks are translated by themselves.
   */
  t: (text: string, values?: Record<string, string | number>) => string
  /** The same with a number: one text for 1 and one for the rest, where {n} is the number. */
  tn: (one: string, many: string, n: number, values?: Record<string, string | number>) => string
  /** A date in that language, in UTC, with the time when the second value is true. */
  date: (at: Date, time?: boolean) => string
  /** The code of that language, such as en or nb. */
  readonly language: string
  /** The value of one of the settings in phurmur.json. */
  setting: (key: string) => any
  /** Writes to the extension's log, which the admin can read. */
  log: (message: string) => void
  /** Runs before the extension is turned off, updated or reloaded. */
  onStop: (run: () => unknown) => void

  on: <E extends keyof Events>(event: E, run: (data: Events[E]) => unknown) => void
  slot: <S extends keyof Slots, D>(
    slot: S,
    def: {
      /** Runs once for all items on the page, so a page needs one query instead of one per post. */
      prepare?: (items: Slots[S][], context: SlotContext) => Awaitable<D>
      render: (item: Slots[S], context: SlotContext, prepared: D) => Awaitable<Html>
    },
  ) => void
  /**
   * Adds a block to the layout editor. Its name in layouts and themes is <extension id>-<slug>.
   * data holds the fields of the schema, always complete. Return nothing to leave the block out.
   */
  block: (def: BlockInfo & { render: (data: Record<string, any>, context: BlockContext) => Awaitable<Html> }) => void
  /** Turns Markdown into HTML, with the same limits as a post. */
  markdown: (text: string) => Html
  /** Changes the finished HTML of a post. The result is not cleaned, so escape what you add. */
  postHtml: (change: (html: string, post: Post) => Awaitable<string>) => void
  /** Looks at a topic or reply before it is saved. postId is null for a new one, and set for an edit. Return a message to refuse it, or { hold } to let a moderator decide. */
  checkPost: (check: (post: { memberId: string; sectionId: string; title: string | null; body: string; postId: string | null }) => Awaitable<CheckResult>) => void
  /**
   * For what the extension keeps about members. export is added to the file a member can download. remove runs
   * after an account is deleted; rows that refer to public.users with ON DELETE CASCADE are gone by then.
   */
  memberData: (def: { export?: (member: Member) => unknown; remove?: (member: Member) => unknown }) => void
  permission: (def: { id: string; label: string; scope?: 'forum' | 'section'; defaults?: ('guests' | 'members' | 'moderators')[] }) => void

  /** Needs "pages". Addresses are /x/<extension id>/<path>, and :name matches one part. */
  route: (method: 'GET' | 'POST', path: string, handle: (request: RouteRequest) => Awaitable<RouteResult>) => void
  url: (path: string) => string
  /**
   * Needs "pages". Something the admin can choose as the front page of the forum. An extension can offer several, such as a magazine
   * and a blog. It is at /, with the query of the address, and gets the whole width between the header and the footer.
   */
  frontPage: (def: { id: string; name: string; description?: string; /** The id of a layout of this extension, whose blocks go around what render gives. */ layout?: string; render: (request: Viewer & { query: Record<string, string> }) => Awaitable<FrontPageResult> }) => void
  /**
   * Needs "pages". A page of this extension that the admin can arrange under Layout, with blocks beside, above and below it.
   * blocks is how it starts. example gives an address to show it at, and a front page has one already.
   */
  layout: (def: { id: string; name: string; blocks: { [area in 'above' | 'left' | 'main' | 'side' | 'below']?: StartBlock[] }; example?: () => Awaitable<string | null> }) => void
  /**
   * Needs "pages". Shows the topics in some sections in another way: the first post as you design it, and the replies as comments below.
   * What moderators need stays. Return nothing from render to show the topic as usual.
   */
  topicPage: (def: {
    section: (id: string) => boolean
    render: (page: TopicPage) => Awaitable<Html>
    layout?: string
    /** Gives those who write the first post tools to build it with blocks: columns, notes, wide images and more. */
    blocks?: boolean
    /** What the buttons say instead of New topic and Post topic. */
    words?: { write?: string; publish?: string }
  }) => void
  /**
   * Says which reply answers a topic, by the id of the post, so that search engines can show it as a question with its answer.
   * Return nothing when there is none.
   */
  answer: (find: (topic: Topic) => Awaitable<string | null | undefined>) => void
  /** Adds one of its pages to the menu for admins, for moderators, or for every member under their picture. With a permission, only those who have it, in any section, see the link. */
  link: (def: { place: 'admin' | 'moderation' | 'menu'; label: string; path: string; permission?: string }) => void
  /** The picture and name of a member, as everywhere on the forum. Takes a post too. */
  person: (who: { username?: string; author?: string | null; avatar: string | null }) => Html
  /** The first words of a text in Markdown, and the address of its first picture, both without what is hidden. */
  summary: (text: string, length?: number) => { text: string; image: string | null }

  /** Only what everyone who can see the section sees, so nothing waiting or hidden. */
  topics: {
    get: (id: string) => Promise<Topic | null>
    /** At most 100. offset skips that many. With pinned, only those that are pinned or only the others. */
    newest: (options?: { sectionId?: string; sectionIds?: string[]; memberId?: string; pinned?: boolean; limit?: number; offset?: number }) => Promise<Topic[]>
    /** Those of the ids that can be shown, in the same order. */
    list: (ids: string[]) => Promise<Topic[]>
    url: (topic: Topic, postNumber?: number) => string
    /** Needs "content.write". */
    create: (input: { sectionId: string; memberId: string | null; title: string; body: string }) => Promise<Topic>
  }
  posts: {
    get: (id: string) => Promise<Post | null>
    /** The first post of each topic, by the id of the topic. */
    first: (topicIds: string[]) => Promise<Map<string, Post>>
    /** Needs "content.write". Null when the topic is gone. */
    reply: (input: { topicId: string; memberId: string | null; body: string }) => Promise<Post | null>
    /** The spam limits, for text a member writes in your own form. A problem is a message for the member, and hold a reason why a post like it would wait for a moderator. */
    check: (input: { sectionId: string; memberId: string; text: string }) => Promise<{ problem?: string; hold?: string }>
    /** Writes what a moderator did to a post into the moderators' log. */
    moderated: (input: { post: Post; memberId: string; what: string }) => Promise<void>
  }
  sections: { list: () => Promise<Section[]> }
  /**
   * Needs "spaces". Sections that belong to this extension, with members of their own. They aren't in the lists of sections,
   * so the extension shows where they are. Who is in one may write there, and who leads it also moderates it.
   * Admins and those who moderate the whole forum get in everywhere.
   */
  spaces: {
    /** The address of the page with all of them, for the links at the top of each. */
    home: (def: { label: string; path: string }) => void
    create: (input: { name: string; description?: string; icon?: string; colour?: string; view: 'everyone' | 'people' }) => Promise<Section>
    update: (id: string, changes: { name?: string; description?: string; icon?: string; colour?: string; view?: 'everyone' | 'people' }) => Promise<void>
    /** With everything in it, for good. */
    remove: (id: string) => Promise<void>
    /** Without checking who may see them. */
    list: (ids?: string[]) => Promise<Space[]>
    url: (section: Section) => string
    /** Those who lead it first. since is when they came. */
    people: (id: string) => Promise<(Member & { role: SpaceRole; since: Date })[]>
    /** By the id of the section. */
    rolesOf: (memberId: string) => Promise<Map<string, SpaceRole>>
    /** Puts a member in, changes what they are, or takes them out with null. */
    setRole: (id: string, memberId: string, role: SpaceRole | null) => Promise<void>
  }
  members: {
    get: (id: string) => Promise<Member | null>
    /** By username, in capitals or not. */
    find: (username: string) => Promise<Member | null>
    /** Who has a permission, by name and at most 200. Those who are suspended are left out. */
    who: (permission: string, sectionId?: string) => Promise<Member[]>
    /** Whether this member has a permission, such as before you notify them. */
    can: (id: string, permission: string, sectionId?: string) => Promise<boolean>
    /** Needs "mail". Sends in the background, without showing the address to the extension. A function runs in the member's language. */
    mail: (id: string, message: InTheirLanguage<{ subject: string; text: string }>) => Promise<void>
  }
  /** Needs "notifications". Shows a line under the member's notifications, which leads to a path on this forum. A function runs in the member's language. */
  notify: (memberId: string, message: InTheirLanguage<{ text: string; path: string }>) => Promise<void>

  /** Needs "database". Queries run in the extension's own schema; Phurmur's tables are in "public". */
  readonly sql: Sql
  /** Needs "jobs". */
  jobs: {
    define: (name: string, run: (data: any) => unknown) => void
    add: (name: string, data?: unknown, runAt?: Date) => Promise<void>
    every: (minutes: number, name: string, run: () => unknown) => void
  }
  /** Needs "http". Only https, and only the hosts in phurmur.json. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>
}

export type Setup = (phurmur: ExtensionApi) => unknown
