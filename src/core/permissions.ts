import type { SessionUser } from '../members/queries.ts'
import type { Who } from '../web/context.tsx'
import type { Db } from '../db/client.ts'
import { t } from './i18n.ts'

export type SystemGroup = 'guests' | 'members' | 'moderators' | 'admins'
export type PermissionDef = {
  id: string
  label: string
  /** Section permissions can be set differently for each section. */
  scope: 'forum' | 'section'
  /** The built-in groups that have it until an admin changes that. */
  defaults: Exclude<SystemGroup, 'admins'>[]
}
export type Group = {
  id: string; name: string; system: SystemGroup | null
  /** Whether its name is beside what its members write. */
  shown: boolean
  /** Members join by themselves after this many days, with this many posts, and this long without a warning. Null: only an admin adds them. */
  autoDays: number | null; autoPosts: number; autoClean: number
  /** The section of an extension that this group is for. */
  spaceId: string | null
}
/** The names of the built-in groups are translated, and those the admin made are as written. */
export const groupName = (g: Group) => (g.system ? t(g.name) : g.name)
type Rule = { group_id: string; section_id: string | null; permission: string; allowed: boolean }

export const corePermissions: PermissionDef[] = [
  { id: 'section.view', label: 'See the section and its topics', scope: 'section', defaults: ['guests', 'members', 'moderators'] },
  { id: 'topic.create', label: 'Start topics', scope: 'section', defaults: ['members', 'moderators'] },
  { id: 'reply.create', label: 'Reply to topics', scope: 'section', defaults: ['members', 'moderators'] },
  { id: 'image.upload', label: 'Add images to posts', scope: 'forum', defaults: ['members', 'moderators'] },
  { id: 'file.upload', label: 'Attach files to posts', scope: 'forum', defaults: ['members', 'moderators'] },
  { id: 'tag.create', label: 'Make new tags', scope: 'forum', defaults: ['members', 'moderators'] },
  { id: 'message.send', label: 'Send private messages', scope: 'forum', defaults: ['members', 'moderators'] },
  { id: 'api.use', label: 'Make keys for other programs', scope: 'forum', defaults: ['moderators'] },
  { id: 'moderate', label: 'Moderate topics and replies', scope: 'section', defaults: ['moderators'] },
  { id: 'members.warn', label: 'Warn and suspend members', scope: 'forum', defaults: ['moderators'] },
]

/**
 * A person can do something when any of their groups allows it. For each group the most
 * specific rule counts: the section's, then its parent section's, then the general one,
 * then the default. Admins can do everything.
 */
export class Permissions {
  #rules = new Map<string, boolean>()
  #parents = new Map<string, string | null>()
  /** Every group an admin works with. */
  groups: Group[] = []
  /** Those for who is in the sections of extensions. */
  #spaceGroups: Group[] = []
  #owned = new Set<string>()
  /** Set by the extension host, which adds the permissions of enabled extensions. */
  defs = new Map(corePermissions.map((p) => [p.id, p]))

  async load(db: Db) {
    const all = await db<Group[]>`SELECT id, name, system, shown, space_id AS "spaceId",
      auto_days AS "autoDays", auto_posts AS "autoPosts", auto_clean AS "autoClean" FROM groups ORDER BY position, id`
    this.groups = all.filter((g) => !g.spaceId)
    this.#spaceGroups = all.filter((g) => g.spaceId)
    const rules = await db<Rule[]>`SELECT group_id, section_id, permission, allowed FROM permissions`
    this.#rules = new Map(rules.map((r) => [this.#key(r.group_id, r.section_id, r.permission), r.allowed]))
    const sections = await db<{ id: string; parent_id: string | null; extension: string | null }[]>`SELECT id, parent_id, extension FROM sections`
    this.#owned = new Set(sections.filter((s) => s.extension).map((s) => s.id))
    this.#parents = new Map(sections.map((s) => [s.id, s.parent_id]))
  }

  #key = (group: string, section: string | null, permission: string) => `${group}/${section ?? ''}/${permission}`

  /** Every section, for asking in which ones someone can do something. */
  get sections() {
    return [...this.#parents.keys()]
  }

  /** The rule set for exactly this place, or undefined when it is inherited. */
  rule = (group: string, section: string | null, permission: string) => this.#rules.get(this.#key(group, section, permission))

  groupCan(group: Group, permission: string, section: string | null = null): boolean {
    if (group.system === 'admins') return true
    const def = this.defs.get(permission)
    if (!def) return false
    if (section && this.#owned.has(section)) return this.#canInSpace(group, def, section)
    for (let id = section; id; id = this.#parents.get(id) ?? null) {
      const rule = this.rule(group.id, id, permission)
      if (rule !== undefined) return rule
    }
    return this.rule(group.id, null, permission) ?? (group.system !== null && def.defaults.includes(group.system))
  }

  /** In the section of an extension a general rule doesn't let anyone in. Only its own rules do, and those who moderate the whole forum are everywhere. */
  #canInSpace(group: Group, def: PermissionDef, section: string): boolean {
    const own = this.rule(group.id, section, def.id)
    if (own !== undefined) return own
    if (['section.view', 'topic.create', 'reply.create', 'moderate'].includes(def.id)) return this.groupCan(group, 'moderate')
    // What extensions add works as elsewhere, and who leads the section counts as its moderator.
    return this.groupCan(group, def.id) || (!!group.spaceId && def.defaults.includes('moderators') && this.groupCan(group, 'moderate', section))
  }
  isOwned = (section: string) => this.#owned.has(section)
  /** Whether a section is one of the forum's own, or one of an extension that a member with these groups is in. */
  isAmong = (section: string, added: string[]) => !this.#owned.has(section) || this.#spaceGroups.some((g) => g.spaceId === section && added.includes(g.id))
  groupsIn = (section?: string) => [...this.groups, ...this.#spaceGroups.filter((g) => g.spaceId === section)]

  /** The groups of a member, given the ones they were added to. Null means a visitor. */
  groupsOf(added: string[] | null): Group[] {
    return [...this.groups, ...(added?.length ? this.#spaceGroups : [])].filter((g) => (added ? g.system === 'members' || added.includes(g.id) : g.system === 'guests'))
  }

  can = (groups: Group[], permission: string, section: string | null = null) =>
    groups.some((g) => this.groupCan(g, permission, section))

  /** Sets a rule, or removes it when allowed is null. Call load() afterwards. */
  async set(db: Db, group: string, section: string | null, permission: string, allowed: boolean | null) {
    await db`DELETE FROM permissions
      WHERE group_id = ${group} AND permission = ${permission} AND section_id IS NOT DISTINCT FROM ${section}::bigint`
    if (allowed !== null) {
      await db`INSERT INTO permissions (group_id, section_id, permission, allowed)
        VALUES (${group}, ${section}, ${permission}, ${allowed})`
    }
  }
}

/** Those who run the forum: admins, and whoever moderates a section or warns members. Leading the section of an extension isn't that. */
export const isStaff = (permissions: Permissions, groups: Group[]) =>
  groups.some((g) => g.system === 'admins') || permissions.can(groups, 'members.warn') || permissions.sections.some((id) => !permissions.isOwned(id) && permissions.can(groups, 'moderate', id))

/** What someone may do here, by their groups and whether they are suspended. Null is a visitor. */
export function whoOf(permissions: Permissions, user: SessionUser | null): Who {
  const groups = permissions.groupsOf(user?.groups ?? null)
  const isAdmin = groups.some((g) => g.system === 'admins')
  // Admins can't be suspended, also when they became admin afterwards.
  if (user && isAdmin) user.suspended = null
  return {
    user, isAdmin,
    // Someone who is suspended keeps what they may read.
    can: (permission, section) => (!user?.suspended || permission === 'section.view') && permissions.can(groups, permission, section),
  }
}
