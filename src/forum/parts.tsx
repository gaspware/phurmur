import { t, tn } from '../core/i18n.ts'
import { Time } from '../web/parts.tsx'
import type { Section, SectionSummary } from './queries.ts'

export const New = ({ href }: { href?: string }) => (href ? <a class="tag new" href={href}>{t('New')}</a> : <span class="tag new">{t('New')}</span>)

export const SectionList = ({ sections, all, unread }: { sections: SectionSummary[]; all: SectionSummary[]; unread: Set<string> }) => (
  <ul class="list">
    {sections.map((s) => {
      const below = all.filter((x) => x.parentId === s.id)
      // Counts what is in the sections below too, or a busy section would look empty.
      const both = [s, ...below]
      const latest = both.map((x) => x.lastPostAt).filter((d) => d !== null).sort((a, b) => +b - +a)[0]
      return (
        <li>
          <div>
            <h2><a href={`/s/${s.slug}`}>{s.name}</a> {both.some((x) => unread.has(x.id)) && <New />}</h2>
            {s.description && <p>{s.description}</p>}
            {below.length > 0 && <p class="below">{below.map((x) => <a href={`/s/${x.slug}`}>{x.name}</a>)}</p>}
          </div>
          <p class="meta">
            {tn('{n} topic', '{n} topics', both.reduce((n, x) => n + x.topics, 0))}
            {latest && <><br />{t('Latest')} <Time at={latest} /></>}
          </p>
        </li>
      )
    })}
  </ul>
)
export const Crumbs = ({ sections, home = '/' }: { sections: Section[]; home?: string }) => (
  <p class="crumbs"><a href={home}>{t('All sections')}</a>{sections.map((s) => <> / <a href={`/s/${s.slug}`}>{s.name}</a></>)}</p>
)
