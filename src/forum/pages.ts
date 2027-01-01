import type { Layout } from '../blocks/layout.ts'
import type { Db } from '../db/client.ts'

export type OwnPage = { id: string; slug: string; title: string; showTitle: boolean; published: boolean; layout: Layout }

export async function findPage(db: Db, by: { slug: string } | { id: string }): Promise<OwnPage | null> {
  const [row] = await db<OwnPage[]>`SELECT id, slug, title, show_title AS "showTitle", published, layout FROM pages
    WHERE ${'slug' in by ? db`slug = ${by.slug}` : db`id = ${by.id}`}`
  return row ?? null
}
export const listPages = (db: Db) => db<OwnPage[]>`
  SELECT id, slug, title, show_title AS "showTitle", published, layout FROM pages ORDER BY title, id`
