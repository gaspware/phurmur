import type { Db } from '../db/client.ts'
import { notIgnored } from '../members/ignores.ts'

export const RESULTS = 20
export type Result = {
  id: string; number: number; topicId: string; title: string; section: string; author: string | null; createdAt: Date
  /** Parts of the text, with \u0002 and \u0003 around what was found. */
  excerpt: string
}

/**
 * Turns what someone typed into a query for PostgreSQL, or null when there is no word in it.
 * All words must be there and the end of a word may be missing. "..." finds words in a row
 * and -word leaves out. Only letters and numbers go through, so it can't be a wrong query.
 */
export function toQuery(text: string): string | null {
  const wanted: string[] = []
  const unwanted: string[] = []
  for (const [, minus, phrase, word] of text.slice(0, 200).matchAll(/(?:^|(?<=\s))(-?)(?:"([^"]*)"?|(\S+))/g)) {
    const words = (phrase ?? word ?? '').match(/[\p{L}\p{N}\p{M}]+/gu)
    if (!words || wanted.length + unwanted.length >= 12) continue
    const last = words.length - 1
    // Inside quotes the last word is whole too.
    const one = `(${words.map((w, i) => `'${w}'${i === last && phrase === undefined ? ':*' : ''}`).join(' <-> ')})`
    ;(minus ? unwanted : wanted).push(minus ? `!${one}` : one)
  }
  return wanted.length ? [...wanted, ...unwanted].join(' & ') : null
}

/** One page of shown posts, and whether there are more. */
export async function search(
  db: Db, { query, sections, authorId, readerId, newest, page }: { query: string | null; sections: string[]; authorId?: string; readerId?: string; newest: boolean; page: number },
): Promise<{ results: Result[]; more: boolean }> {
  // Hidden text stays hidden in what is shown here. First blocks, then what is inside a line.
  const body = db`regexp_replace(regexp_replace(p.body, ${String.raw`(^|\n)[ >]*:::spoiler[^\n]*(\n(?![ >]*:::[ \t]*(\n|$))[^\n]*)*(\n[ >]*:::[ \t]*|$)`}, ${'\n…\n'}, 'g'), ${String.raw`\|\|([^|]|\|(?!\|))+\|\|`}, '…', 'g')`
  // plain leaves out the addresses of images and quotes.
  // The zero-width space after < keeps PostgreSQL from leaving out what looks like a tag.
  const q = db`to_tsquery('simple', ${query ?? ''})`
  const rows = await db<Result[]>`
    WITH found AS (
      SELECT p.id, p.number, p.author_id, regexp_replace(${body}, ${String.raw`!?\[([^]]*)\]\(/[^)]*\)`}, ${String.raw`\1`}, 'g') AS plain, p.created_at, t.id AS topic_id, t.title, t.section_id
        ${query && !newest ? db`, ts_rank(p.search, ${q}) AS rank` : db``}
      FROM posts p JOIN topics t ON t.id = p.topic_id
      WHERE p.state = 'shown' AND t.state = 'shown' AND t.section_id = ANY (${sections}::bigint[])
        ${query ? db`AND p.search @@ ${q}` : db``} ${authorId ? db`AND p.author_id = ${authorId}` : db`AND ${notIgnored(db, 'p', readerId)}`}
      ORDER BY ${query && !newest ? db`rank DESC, p.id DESC` : db`p.id DESC`}
      LIMIT ${RESULTS + 1} OFFSET ${(page - 1) * RESULTS})
    SELECT f.id, f.number, f.topic_id AS "topicId", f.title, s.name AS section, u.username AS author, f.created_at AS "createdAt",
      ${query ? db`ts_headline('simple', replace(f.plain, '<', ${'<\u200b'}), ${q}, ${'StartSel=\u0002, StopSel=\u0003, MaxFragments=2, MaxWords=30, MinWords=12, FragmentDelimiter=" … "'})` : db`left(f.plain, 200)`} AS excerpt
    FROM found f JOIN sections s ON s.id = f.section_id LEFT JOIN users u ON u.id = f.author_id
    ORDER BY ${query && !newest ? db`f.rank DESC, f.id DESC` : db`f.id DESC`}`
  return { results: rows.slice(0, RESULTS), more: rows.length > RESULTS }
}
