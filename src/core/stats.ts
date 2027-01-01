import type { Sql } from '../db/client.ts'

/** Programs that read pages for search engines and such, as far as they say so. */
const robot = /bot|crawl|spider|slurp|preview|fetch|monitor|curl|wget|python|headless/i

/** Counts what can't be counted afterwards: pages shown and members seen. Only totals for each day are kept. */
export class Stats {
  #views = 0
  constructor(private sql: Sql) {}

  seen(agent: string | undefined) {
    if (agent && !robot.test(agent)) this.#views++
  }

  /** The "statistics" job, every ten minutes, and when the forum stops. */
  async save() {
    const views = this.#views
    this.#views = 0
    const today = this.sql`(now() AT TIME ZONE 'UTC')::date`
    if (views) await this.sql`INSERT INTO day_counts AS d (day, name, n) VALUES (${today}, 'views', ${views}) ON CONFLICT (day, name) DO UPDATE SET n = d.n + excluded.n`
    // Those who signed out since count too, because the number only goes up.
    await this.sql`INSERT INTO day_counts AS d (day, name, n)
      SELECT ${today}, 'members', count(DISTINCT user_id) FROM sessions WHERE last_seen_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      ON CONFLICT (day, name) DO UPDATE SET n = greatest(d.n, excluded.n)`
  }
}
