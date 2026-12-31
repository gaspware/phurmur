import type { Sql } from './db.ts'

export type Link = { label: string; url: string }
export type Settings = {
  name: string
  accent: string
  headerLinks: Link[]
  footerLinks: Link[]
}

const defaults: Settings = { name: 'Phurmur', accent: '#a3324a', headerLinks: [], footerLinks: [] }

export async function getSettings(sql: Sql): Promise<Settings> {
  const rows = await sql<{ key: string; value: unknown }[]>`SELECT key, value FROM settings`
  return { ...defaults, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) }
}

export async function saveSettings(sql: Sql, settings: Partial<Settings>): Promise<void> {
  const rows = Object.entries(settings).map(([key, value]) => ({ key, value: sql.json(value) }))
  if (!rows.length) return
  await sql`INSERT INTO settings ${sql(rows)} ON CONFLICT (key) DO UPDATE SET value = excluded.value`
}

export const isColour = (value: string) => /^#[0-9a-f]{6}$/i.test(value)

/** Black or white, whichever is easier to read on the given #rrggbb colour. */
export function textOn(colour: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(colour.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff'
}

/** Reads one "Label | address" per line. Returns the first bad line as an error. */
export function parseLinks(text: string): { links: Link[] } | { error: string } {
  const links: Link[] = []
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.lastIndexOf('|')
    const label = line.slice(0, Math.max(at, 0)).trim()
    const url = line.slice(at + 1).trim()
    const local = /^\/(?![/\\])/.test(url)
    const web = URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)
    if (!label || !(local || web)) return { error: line }
    links.push({ label, url })
  }
  return { links }
}

export const formatLinks = (links: Link[]) => links.map((l) => `${l.label} | ${l.url}`).join('\n')
