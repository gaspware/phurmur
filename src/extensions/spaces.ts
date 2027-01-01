import type { Forum } from '../core/forum.ts'
import type { Db } from '../db/client.ts'
import { isIcon, sectionColours } from '../forum/parts.tsx'
import { findSection, slugify, type Section } from '../forum/queries.ts'
import type { Member, Space, SpaceRole } from './api.ts'

type Input = { name: string; description?: string; icon?: string; colour?: string; view: 'everyone' | 'people' }

/** Sections that belong to an extension. Who is in one is a group, so everything that asks for permission already knows. */
export function createSpaces(forum: Forum, extension: string) {
  const { sql, permissions } = forum

  const own = async (id: string) => {
    const section = await findSection(sql, { id })
    if (section?.extension !== extension) throw new Error(`Section ${id} doesn't belong to this extension`)
    return section
  }
  const check = ({ name, description = '', icon = '', colour = '' }: Partial<Input>) => {
    if (name !== undefined && (!name.trim() || name.length > 60)) throw new Error('A name has 1 to 60 characters')
    if (description.length > 200) throw new Error('A description has at most 200 characters')
    if (!isIcon(icon)) throw new Error('An icon is one emoji or at most two letters')
    if (colour && !(sectionColours as readonly string[]).includes(colour)) throw new Error(`There is no colour ${colour}`)
  }
  const setView = async (db: Db, id: string, view: Input['view']) => {
    await db`DELETE FROM permissions WHERE section_id = ${id} AND permission = 'section.view' AND group_id IN (SELECT id FROM groups WHERE space_id IS NULL)`
    if (view === 'everyone') await db`INSERT INTO permissions (group_id, section_id, permission, allowed) SELECT id, ${id}, 'section.view', true FROM groups WHERE system IN ('guests', 'members')`
  }

  return {
    async create(input: Input): Promise<Section> {
      check(input)
      const id = await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(7340004)`
        // With the extension in front, so it never takes an address the admin wants.
        const start = `${extension}-${slugify(input.name) || 'section'}`
        const used = new Set((await tx<{ slug: string }[]>`SELECT slug FROM sections WHERE starts_with(slug, ${start})`).map((x) => x.slug))
        let slug = start
        for (let n = 2; used.has(slug); n++) slug = `${start}-${n}`
        const [row] = await tx<{ id: string }[]>`INSERT INTO sections (slug, name, description, icon, colour, extension)
          VALUES (${slug}, ${input.name}, ${input.description ?? ''}, ${input.icon ?? ''}, ${input.colour ?? ''}, ${extension}) RETURNING id`
        for (const role of ['member', 'leader'] as const) {
          const [group] = await tx<{ id: string }[]>`INSERT INTO groups (name, position, space_id, role) VALUES (${`${slug} ${role}`}, 20, ${row!.id}, ${role}) RETURNING id`
          for (const permission of ['section.view', 'topic.create', 'reply.create', ...(role === 'leader' ? ['moderate'] : [])]) {
            await tx`INSERT INTO permissions (group_id, section_id, permission, allowed) VALUES (${group!.id}, ${row!.id}, ${permission}, true)`
          }
        }
        await setView(tx, row!.id, input.view)
        return row!.id
      })
      await permissions.load(sql)
      return own(id)
    },

    async update(id: string, changes: Partial<Input>): Promise<void> {
      const old = await own(id)
      check(changes)
      const { view, ...rest } = changes
      const next = { ...old, ...Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== undefined)) } as Section
      await sql.begin(async (tx) => {
        await tx`UPDATE sections SET name = ${next.name}, description = ${next.description}, icon = ${next.icon}, colour = ${next.colour} WHERE id = ${id}`
        if (view) await setView(tx, id, view)
      })
      await permissions.load(sql)
    },

    async remove(id: string): Promise<void> {
      await own(id)
      await sql.begin(async (tx) => {
        await tx`DELETE FROM topics WHERE section_id = ${id}`
        await tx`DELETE FROM sections WHERE id = ${id}`
      })
      await permissions.load(sql)
      await forum.uploads.cleanUp()
    },

    list: (ids?: string[]) => sql<Space[]>`
      SELECT s.id, s.parent_id AS "parentId", s.slug, s.name, s.description, s.position, s.icon, s.colour, s.extension,
        CASE WHEN EXISTS (SELECT 1 FROM permissions p JOIN groups g ON g.id = p.group_id WHERE p.section_id = s.id AND g.system = 'guests' AND p.permission = 'section.view' AND p.allowed)
          THEN 'everyone' ELSE 'people' END AS view,
        (SELECT count(*)::int FROM user_groups m JOIN groups g ON g.id = m.group_id WHERE g.space_id = s.id) AS people,
        (SELECT count(*)::int FROM topics WHERE section_id = s.id AND state = 'shown') AS topics,
        (SELECT max(last_post_at) FROM topics WHERE section_id = s.id AND state = 'shown') AS "lastPostAt"
      FROM sections s WHERE s.extension = ${extension} ${ids ? sql`AND s.id = ANY (${ids}::bigint[])` : sql``} ORDER BY lower(s.name), s.id`,

    people: (id: string) => sql<(Member & { role: SpaceRole; since: Date })[]>`
      SELECT u.id, u.username, u.created_at AS "createdAt", '/uploads/' || u.avatar AS avatar, g.role, m.added_at AS since
      FROM user_groups m JOIN groups g ON g.id = m.group_id JOIN sections s ON s.id = g.space_id AND s.extension = ${extension} JOIN users u ON u.id = m.user_id
      WHERE g.space_id = ${id} ORDER BY g.role, m.added_at, u.id`,

    async rolesOf(memberId: string): Promise<Map<string, SpaceRole>> {
      const rows = await sql<{ id: string; role: SpaceRole }[]>`SELECT g.space_id AS id, g.role FROM user_groups m JOIN groups g ON g.id = m.group_id
        JOIN sections s ON s.id = g.space_id AND s.extension = ${extension} WHERE m.user_id = ${memberId}`
      return new Map(rows.map((x) => [x.id, x.role]))
    },

    /** Puts a member in, changes what they are, or takes them out with null. */
    async setRole(id: string, memberId: string, role: SpaceRole | null): Promise<void> {
      await own(id)
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM sections WHERE id = ${id} FOR UPDATE`
        const old = await tx<{ since: Date }[]>`DELETE FROM user_groups WHERE user_id = ${memberId} AND group_id IN (SELECT id FROM groups WHERE space_id = ${id}) RETURNING added_at AS since`
        if (role) await tx`INSERT INTO user_groups (user_id, group_id, added_at) SELECT u.id, g.id, ${old[0]?.since ?? new Date()} FROM users u, groups g WHERE u.id = ${memberId} AND g.space_id = ${id} AND g.role = ${role}`
      })
      forum.live.members([memberId])
    },
  }
}
