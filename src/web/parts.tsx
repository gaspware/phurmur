import type { Child } from 'hono/jsx'
import { t } from '../core/i18n.ts'

const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
const dateOnly = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })
export const Time = ({ at, day }: { at: Date; day?: boolean }) => (
  <time datetime={at.toISOString()}>{day ? dateOnly.format(at) : `${dateTime.format(at)} UTC`}</time>
)

export const Problem = ({ text }: { text?: string | null }) => (text ? <p class="problem" role="alert">{text}</p> : null)
export const Notice = ({ text }: { text?: string | null }) => (text ? <p class="notice" role="status">{text}</p> : null)

export const Author = ({ name }: { name: string | null }) =>
  name ? <a class="author" href={`/u/${encodeURIComponent(name)}`}>{name}</a> : <span class="author">{t('Deleted member')}</span>

/** Decoration next to the name, so screen readers skip it. */
export const Avatar = ({ name, src }: { name: string | null; src: string | null }) => (
  <span class="avatar" aria-hidden="true">{src ? <img src={src} alt="" loading="lazy" /> : (name ?? '?').slice(0, 1).toUpperCase()}</span>
)

export const Pager = ({ path, page, pages }: { path: string; page: number; pages: number }) =>
  pages < 2 ? null : (
    <nav class="pager" aria-label={t('Pages')}>
      {page > 1 && <a rel="prev" href={`${path}?page=${page - 1}`}>{t('Previous')}</a>}
      <span>{t('Page {page} of {pages}', { page, pages })}</span>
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
export const Check = ({ name, label, checked }: { name: string; label: string; checked: boolean }) => (
  <label class="check"><input type="checkbox" name={name} value="yes" checked={checked} /> {label}</label>
)
