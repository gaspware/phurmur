import type { Db, Sql } from '../db/client.ts'

export type JobHandler = (data: any) => unknown
const MAX_ATTEMPTS = 5

/** Background work, kept in the database so it survives a restart. */
export class Jobs {
  /** Looks up a handler by name. Jobs of disabled extensions have none and wait. */
  handler: (name: string) => JobHandler | undefined = () => undefined
  schedules: () => { name: string; minutes: number; run: () => unknown }[] = () => []
  #timer: NodeJS.Timeout | undefined
  #running: Promise<void> | undefined
  #again = false

  constructor(private sql: Sql, private report: (source: string, err: unknown) => void) {}

  async add(db: Db, name: string, data: unknown = {}, runAt = new Date()) {
    await db`INSERT INTO jobs (name, data, run_at) VALUES (${name}, ${db.json(data as any)}, ${runAt})`
    // A moment later, so a surrounding transaction can finish first.
    if (this.#timer) setTimeout(() => void this.run(), 50).unref()
  }

  start() {
    this.#timer = setInterval(() => void this.run(), 10_000)
    void this.run()
  }

  async stop() {
    clearInterval(this.#timer)
    this.#timer = undefined
    await this.#running
  }

  /** Does everything that is due. Calls during a run make it go round once more. */
  run(): Promise<void> {
    if (this.#running) {
      this.#again = true
      return this.#running
    }
    return (this.#running = (async () => {
      do {
        this.#again = false
        await this.#runSchedules()
        while (await this.#runNext());
      } while (this.#again)
    })().catch((err) => this.report('jobs', err)).finally(() => (this.#running = undefined)))
  }

  async #runSchedules() {
    for (const { name, minutes, run } of this.schedules()) {
      const claimed = await this.sql`
        INSERT INTO schedules AS s (name, last_run) VALUES (${name}, now())
        ON CONFLICT (name) DO UPDATE SET last_run = now()
          WHERE s.last_run <= now() - ${minutes} * interval '1 minute'
        RETURNING name`
      if (!claimed.length) continue
      try {
        await run()
      } catch (err) {
        this.report(name, err)
      }
    }
  }

  #skipped = new Set<string>()
  async #runNext(): Promise<boolean> {
    const skip = [...this.#skipped]
    const [job] = await this.sql<{ id: string; name: string; data: unknown; attempts: number }[]>`
      UPDATE jobs SET locked_at = now(), attempts = attempts + 1
      WHERE id = (
        SELECT id FROM jobs
        WHERE run_at <= now() AND attempts < ${MAX_ATTEMPTS} AND id <> ALL (${skip}::bigint[])
          -- A job still locked after ten minutes was cut off by a crash.
          AND (locked_at IS NULL OR locked_at < now() - interval '10 minutes')
        ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, name, data, attempts`
    if (!job) {
      this.#skipped.clear()
      return false
    }
    const handler = this.handler(job.name)
    if (!handler) {
      this.#skipped.add(job.id)
      await this.sql`UPDATE jobs SET locked_at = NULL, attempts = attempts - 1 WHERE id = ${job.id}`
      return true
    }
    try {
      await handler(job.data)
      await this.sql`DELETE FROM jobs WHERE id = ${job.id}`
    } catch (err) {
      this.report(job.name, err)
      await this.sql`UPDATE jobs SET locked_at = NULL, last_error = ${String(err)},
        run_at = now() + ${job.attempts ** 2} * interval '1 minute' WHERE id = ${job.id}`
    }
    return true
  }
}
