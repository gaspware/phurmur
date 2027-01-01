import { formatDate, formatNumber, t } from '../core/i18n.ts'
import type { Db } from '../db/client.ts'
import type { App, C, Web } from '../web/context.tsx'
import { Author } from '../web/parts.tsx'
import { createShell } from './shell.tsx'

/** Days in the period, and days in one bar. */
const periods = { month: [30, 1], quarter: [91, 7], year: [364, 28] } as const
type Period = keyof typeof periods
type Step = { from: Date; views: number | null; members: number | null; joined: number; topics: number; replies: number; writers: number }
type Key = Exclude<keyof Step, 'from'>

/** The numbers for each bar, oldest first. Also for the period before, to compare with. Days are in UTC. */
async function countSteps(db: Db, days: number, size: number): Promise<Step[]> {
  const first = db`((now() AT TIME ZONE 'UTC')::date - ${days * 2 - 1}::int)`
  /** Which bar a moment belongs to. */
  const bar = (at: ReturnType<Db>) => db`((${at})::date - ${first}) / ${size}::int`
  const since = db`${first}::timestamp AT TIME ZONE 'UTC'`
  return db<Step[]>`
    WITH bars AS (SELECT n AS bar, ${first} + n * ${size}::int AS "from" FROM generate_series(0, ${(days * 2) / size - 1}::int) n),
    wrote AS (SELECT ${bar(db`p.created_at AT TIME ZONE 'UTC'`)} AS bar, count(*) FILTER (WHERE p.number = 1)::int AS topics,
      count(*) FILTER (WHERE p.number > 1)::int AS replies, count(DISTINCT p.author_id)::int AS writers
      FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.created_at >= ${since} AND p.state = 'shown' AND t.state = 'shown' GROUP BY 1),
    came AS (SELECT ${bar(db`created_at AT TIME ZONE 'UTC'`)} AS bar, count(*)::int AS joined FROM users WHERE created_at >= ${since} AND email_confirmed_at IS NOT NULL GROUP BY 1),
    seen AS (SELECT ${bar(db`day`)} AS bar, (sum(n) FILTER (WHERE name = 'views'))::int AS views, (avg(n) FILTER (WHERE name = 'members'))::int AS members FROM day_counts WHERE day >= ${first} GROUP BY 1)
    SELECT b."from", s.views, s.members, coalesce(c.joined, 0) AS joined, coalesce(w.topics, 0) AS topics, coalesce(w.replies, 0) AS replies, coalesce(w.writers, 0) AS writers
    FROM bars b LEFT JOIN wrote w USING (bar) LEFT JOIN came c USING (bar) LEFT JOIN seen s USING (bar) ORDER BY bar`
}

/** How quickly topics get an answer from someone else. */
const answers = async (db: Db, days: number) => (await db<{ topics: number; answered: number; hours: number | null }[]>`
  SELECT count(*)::int AS topics, count(r.at)::int AS answered, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.at - t.created_at) / 3600)::float AS hours
  FROM topics t LEFT JOIN LATERAL (SELECT min(created_at) AS at FROM posts WHERE topic_id = t.id AND number > 1 AND state = 'shown' AND author_id IS DISTINCT FROM t.author_id) r ON true
  WHERE t.state = 'shown' AND t.created_at > now() - ${days} * interval '1 day'`)[0]!
const busiest = (db: Db, days: number) => db<{ id: string; name: string; slug: string; posts: number }[]>`
  SELECT s.id, s.name, s.slug, count(*)::int AS posts FROM posts p JOIN topics t ON t.id = p.topic_id JOIN sections s ON s.id = t.section_id
  WHERE p.created_at > now() - ${days} * interval '1 day' AND p.state = 'shown' AND t.state = 'shown' GROUP BY s.id ORDER BY posts DESC, s.id LIMIT 8`
const writers = (db: Db, days: number) => db<{ username: string; posts: number }[]>`
  SELECT u.username, count(*)::int AS posts FROM posts p JOIN topics t ON t.id = p.topic_id JOIN users u ON u.id = p.author_id
  WHERE p.created_at > now() - ${days} * interval '1 day' AND p.state = 'shown' AND t.state = 'shown' GROUP BY u.id ORDER BY posts DESC, u.id LIMIT 8`

/** The next round number, for the top of a chart. */
function roundUp(n: number): number {
  const unit = 10 ** Math.floor(Math.log10(Math.max(n, 1)))
  return Math.max(2, [1, 2, 4, 5, 10].map((x) => x * unit).find((x) => x >= n)!)
}

const [W, H, LEFT, BASE, TOP] = [520, 150, 66, 126, 10]
/** Bars over time, drawn on the server so it works without JavaScript. Pointing at one shows its number. */
const Bars = ({ label, steps, value, when }: { label: string; steps: Step[]; value: (s: Step) => number | null; when: (s: Step) => string }) => {
  const top = roundUp(Math.max(...steps.map((s) => value(s) ?? 0)))
  const slot = (W - LEFT) / steps.length
  const wide = Math.min(24, Math.max(2, slot - 2))
  const y = (n: number) => BASE - (n / top) * (BASE - TOP)
  return (
    <svg class="bars" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {[0, top / 2, top].map((n) => (
        <g class={n ? 'grid' : 'base'}><line x1={LEFT} x2={W} y1={y(n)} y2={y(n)} />{Number.isInteger(n) && <text x={LEFT - 6} y={y(n) + 4} text-anchor="end">{formatNumber(n)}</text>}</g>
      ))}
      {steps.map((s, i) => {
        const n = value(s)
        const x = LEFT + i * slot + (slot - wide) / 2
        const high = Math.max(n ? 1.5 : 0, BASE - y(n ?? 0))
        const r = Math.min(4, wide / 2, high)
        return (
          <g class="bar">
            <rect class="hit" x={LEFT + i * slot} y={TOP} width={slot} height={BASE - TOP} />
            {!!n && <path d={`M${x} ${BASE}v${-(high - r)}q0 ${-r} ${r} ${-r}h${wide - 2 * r}q${r} 0 ${r} ${r}v${high - r}z`} />}
            <title>{`${when(s)}: ${n === null ? t('not counted') : formatNumber(n)}`}</title>
          </g>
        )
      })}
      {[0, Math.floor(steps.length / 2), steps.length - 1].map((i, k) => (
        <text x={k === 2 ? W : LEFT + i * slot + (k === 1 ? slot / 2 : 0)} y={H - 6} text-anchor={(['start', 'middle', 'end'] as const)[k]}>{formatDate(steps[i]!.from)}</text>
      ))}
    </svg>
  )
}

export function statisticsRoutes(app: App, web: Web) {
  const { sql } = web.forum
  const { show } = createShell(web)

  app.get('/admin/statistics', async (c: C) => {
    const asked = c.req.query('period') ?? ''
    const period: Period = Object.hasOwn(periods, asked) ? (asked as Period) : 'month'
    const [days, size] = periods[period]
    const [all, speed, sections, people] = await Promise.all([countSteps(sql, days, size), answers(sql, days), busiest(sql, days), writers(sql, days)])
    const [before, now] = [all.slice(0, all.length / 2), all.slice(all.length / 2)]
    const names: Record<Period, string> = { month: t('30 days'), quarter: t('3 months'), year: t('A year') }
    const when = (s: Step) => (size === 1 ? formatDate(s.from) : `${formatDate(s.from)} – ${formatDate(new Date(+s.from + (size - 1) * 86_400_000))}`)
    const sum = (list: Step[], key: Key) => (list.some((s) => s[key] !== null) ? list.reduce((n, s) => n + (s[key] ?? 0), 0) : null)
    const per = size === 1 ? t('each day') : size === 7 ? t('each week') : t('every four weeks')
    const Chart = ({ name, of, help }: { name: string; of: Key; help?: string }) => {
      // Members are an average of days, so adding them up would say nothing.
      const total = (list: Step[]) => (of !== 'members' && of !== 'writers' ? sum(list, of) : (() => {
        const known = list.filter((s) => s[of] !== null)
        return known.length ? Math.round(sum(known, of)! / known.length) : null
      })())
      const [a, b] = [total(now), total(before)]
      return (
        <section class="panel chart">
          <h2>{name}</h2>
          <p class="big">{a === null ? '–' : formatNumber(a)}</p>
          <p class="meta">{b === null ? t('Not counted in the period before') : t('{n} in the period before', { n: formatNumber(b) })}</p>
          <Bars label={`${name}, ${per}`} steps={now} value={(s) => s[of]} when={when} />
          {help && <p class="meta">{help}</p>}
        </section>
      )
    }
    const hours = speed.hours
    const List = ({ title, rows }: { title: string; rows: { name: unknown; n: number }[] }) => (
      <section class="panel">
        <h2>{title}</h2>
        {rows.length ? (
          <table class="ranked"><thead class="unseen"><tr><th>{t('Name')}</th><th>{t('Posts')}</th></tr></thead>
            <tbody>{rows.map((r) => <tr><td>{r.name as never}</td><td><meter max={rows[0]!.n} value={r.n} aria-hidden="true"></meter></td><td class="n">{formatNumber(r.n)}</td></tr>)}</tbody></table>
        ) : <p>{t('None yet.')}</p>}
      </section>
    )
    return show(c, t('Statistics'), (
      <>
        <nav class="tabs" aria-label={t('Period')}>
          {(Object.keys(periods) as Period[]).map((p) => <a href={`/admin/statistics?period=${p}`} aria-current={p === period ? 'page' : undefined}>{names[p]}</a>)}
        </nav>
        <div class="charts">
          <Chart name={t('Topics')} of="topics" />
          <Chart name={t('Replies')} of="replies" />
          <Chart name={t('Members who wrote')} of="writers" help={size === 1 ? t('The large number is the average of a day.') : t('The large number is the average of a bar.')} />
          <Chart name={t('New members')} of="joined" />
          <Chart name={t('Members who were here')} of="members" help={t('The average of a day.')} />
          <Chart name={t('Pages shown')} of="views" help={t('Without search engines, as far as they say who they are.')} />
          <section class="panel">
            <h2>{t('Topics with an answer')}</h2>
            <p class="big">{speed.topics ? `${Math.round((speed.answered / speed.topics) * 100)} %` : '–'}</p>
            <p class="meta">{t('{answered} of {topics} new topics have a reply from someone else.', { answered: formatNumber(speed.answered), topics: formatNumber(speed.topics) })}</p>
            {hours !== null && <p>{hours < 1 ? t('Half of them within {n} minutes.', { n: Math.max(1, Math.round(hours * 60)) }) : hours < 48 ? t('Half of them within {n} hours.', { n: Math.max(1, Math.round(hours)) }) : t('Half of them within {n} days.', { n: Math.round(hours / 24) })}</p>}
          </section>
          <List title={t('Busiest sections')} rows={sections.map((s) => ({ name: <a href={`/s/${s.slug}`}>{s.name}</a>, n: s.posts }))} />
          <List title={t('Who wrote most')} rows={people.map((p) => ({ name: <Author name={p.username} />, n: p.posts }))} />
        </div>
        <details>
          <summary>{t('All numbers as a table')}</summary>
          <div class="scroll">
            <table>
              <thead><tr><th>{t('From')}</th><th>{t('Topics')}</th><th>{t('Replies')}</th><th>{t('Members who wrote')}</th><th>{t('New members')}</th><th>{t('Members who were here')}</th><th>{t('Pages shown')}</th></tr></thead>
              <tbody>{[...now].reverse().map((s) => <tr><th>{formatDate(s.from)}</th>{([s.topics, s.replies, s.writers, s.joined, s.members, s.views]).map((n) => <td>{n === null ? '–' : formatNumber(n)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </details>
        <p class="meta">{t('Pages and members who were here are counted from the day this was added. Only totals are kept, never who looked at what. Days are in UTC.')}</p>
      </>
    ))
  })
}
