import type { Child } from 'hono/jsx'
import { formatDate, t, tn } from '../core/i18n.ts'

/** How long ago something was, or the date when that is more than a week. The exact time shows when you point at it. */
export const Time = ({ at, day, exact }: { at: Date; day?: boolean; exact?: boolean }) => {
  const full = `${formatDate(at, true)} UTC`
  return <time datetime={at.toISOString()} title={full}>{exact || +at > Date.now() + 60_000 ? full : day ? formatDate(at) : ago(at)}</time>
}
function ago(at: Date): string {
  const minutes = Math.floor((Date.now() - +at) / 60_000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  return minutes < 1 ? t('just now') : minutes < 60 ? t('{n} min ago', { n: minutes })
    : hours < 24 ? tn('{n} hour ago', '{n} hours ago', hours) : days < 8 ? tn('{n} day ago', '{n} days ago', days) : formatDate(at)
}

export const Problem = ({ text }: { text?: string | null }) => (text ? <p class="problem" role="alert">{text}</p> : null)
export const Notice = ({ text }: { text?: string | null }) => (text ? <p class="notice" role="status">{text}</p> : null)

export const Author = ({ name }: { name: string | null }) =>
  name ? <a class="author" href={`/u/${encodeURIComponent(name)}`}>{name}</a> : <span class="author">{t('Deleted member')}</span>

/** Decoration next to the name, so screen readers skip it. */
export const Avatar = ({ name, src }: { name: string | null; src: string | null }) => (
  <span class="avatar" aria-hidden="true">{src ? <img src={src} alt="" loading="lazy" /> : (name ?? '?').slice(0, 1).toUpperCase()}</span>
)

/** Both together, as HTML that extensions can use. */
export const personHtml = (name: string | null, src: string | null) => <span class="by"><Avatar name={name} src={src} /><Author name={name} /></span>

export const Pager = ({ path, page, pages }: { path: string; page: number; pages: number }) =>
  pages < 2 ? null : (
    <nav class="pager" aria-label={t('Pages')}>
      {page > 1 && <a rel="prev" href={`${path}?page=${page - 1}`}>{t('Previous')}</a>}
      {[...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).map((n, i, all) => (
        <>
          {i > 0 && n - all[i - 1]! > 1 && <span aria-hidden="true">…</span>}
          {n === page
            ? <span class="here" aria-current="page"><span class="unseen">{t('Page {page} of {pages}', { page, pages })}</span><span aria-hidden="true">{n}</span></span>
            : <a href={n === 1 ? path : `${path}?page=${n}`} aria-label={t('Page {page}', { page: n })}>{n}</a>}
        </>
      ))}
      {page < pages && <a rel="next" href={`${path}?page=${page + 1}`}>{t('Next')}</a>}
    </nav>
  )

type FieldProps = {
  name: string; label: string; value?: string | number; type?: string; help?: Child
  required?: boolean; maxlength?: number; minlength?: number; autocomplete?: string; placeholder?: string; rows?: number
}
/** A labelled input, or a text area when rows is set. */
export const Field = ({ name, label, help, value, rows, type = 'text', ...rest }: FieldProps) => {
  const more = { id: name, name, ...rest, 'aria-describedby': help ? `${name}-help` : undefined }
  return (
    <>
      <label for={name}>{label}</label>
      {rows ? <textarea rows={rows} {...more}>{value}</textarea> : <input type={type} value={value} {...more} />}
      {help && <p id={`${name}-help`} class="meta">{help}</p>}
    </>
  )
}
export const Select = ({ name, label, value, options, help }: { name: string; label: string; value: string; options: [string, string][]; help?: string }) => (
  <>
    <label for={name}>{label}</label>
    <select id={name} name={name} aria-describedby={help ? `${name}-help` : undefined}>
      {options.map(([v, text]) => <option value={v} selected={v === value}>{text}</option>)}
    </select>
    {help && <p id={`${name}-help`} class="meta">{help}</p>}
  </>
)
/** The title of a page, so that the ones after the first have another. */
export const onPage = (title: string, page: number) => (page > 1 ? t('{title}, page {n}', { title, n: page }) : title)
export const Check = ({ name, label, checked }: { name: string; label: string; checked: boolean }) => (
  <label class="check"><input type="checkbox" name={name} value="yes" checked={checked} /> {label}</label>
)
