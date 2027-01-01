import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
import { testMailbox } from '../core/pop3.ts'
import type { Settings } from '../core/settings.ts'
import { validEmail } from '../members/queries.ts'
import type { Web } from '../web/context.tsx'
import { Field } from '../web/parts.tsx'

export const MailFields = ({ s, v }: { s: Readonly<Settings>; v?: Record<string, string> }) => (
  <>
    <Field name="smtpHost" label={t('Mail server')} value={v?.smtpHost ?? s.smtpHost} placeholder="smtp.example.com" />
    <Field name="smtpPort" label={t('Port')} type="number" value={v?.smtpPort ?? s.smtpPort} help={t('Usually 587, or 465.')} />
    <Field name="smtpUser" label={t('Username')} value={v?.smtpUser ?? s.smtpUser} autocomplete="off" />
    <Field name="smtpPassword" label={t('Password')} type="password" autocomplete="off" help={s.smtpPassword ? t('Saved. Leave empty to keep it.') : undefined} />
    <Field name="mailFrom" label={t('Send from')} type="email" value={v?.mailFrom ?? s.mailFrom} placeholder="forum@example.com" />
  </>
)

/** Saves the mail server, or says what is wrong. */
export async function saveMail(forum: Forum, f: Awaited<ReturnType<Web['form']>>): Promise<string | undefined> {
  const v = f.values('smtpHost', 'smtpPort', 'smtpUser', 'mailFrom')
  const port = Number(v.smtpPort)
  if (v.smtpHost && !/^[A-Za-z0-9.-]+$/.test(v.smtpHost)) return t('The mail server must be a name such as smtp.example.com.')
  if (!Number.isInteger(port) || port < 1 || port > 65535) return t('The port must be a number, usually 587.')
  if (v.smtpHost && !validEmail(v.mailFrom)) return t('Fill in the address to send from.')
  // A new server must not be sent the old server's password.
  const moved = v.smtpHost !== forum.settings.all.smtpHost
  const password = f.keep('smtpPassword')
  await forum.settings.save(forum.sql, {
    smtpHost: v.smtpHost, smtpPort: port, smtpUser: v.smtpUser, mailFrom: v.mailFrom,
    ...(password || moved ? { smtpPassword: password } : {}),
  })
}

export const MailInFields = ({ s, v }: { s: Readonly<Settings>; v?: Record<string, string> }) => (
  <>
    <Field name="inHost" label={t('Mail server for reading (POP3)')} value={v?.inHost ?? s.inHost} placeholder="pop.example.com" help={t('Leave empty to turn this off.')} />
    <Field name="inPort" label={t('Port')} type="number" value={v?.inPort ?? s.inPort} help={t('Usually 995.')} />
    <Field name="inUser" label={t('Username')} value={v?.inUser ?? s.inUser} autocomplete="off" />
    <Field name="inPassword" label={t('Password')} type="password" autocomplete="off" help={s.inPassword ? t('Saved. Leave empty to keep it.') : undefined} />
    <Field name="inAddress" label={t('Address of the mailbox')} type="email" value={v?.inAddress ?? s.inAddress} placeholder="reply@example.com"
      help={t('The forum adds a code before the @, such as reply+code@example.com. The mailbox must accept that.')} />
  </>
)
export const MAIL_IN = ['inHost', 'inPort', 'inUser', 'inAddress'] as const

/** Saves the mailbox for answers after looking into it, or says what is wrong. */
export async function saveMailIn(forum: Forum, f: Awaited<ReturnType<Web['form']>>): Promise<string | undefined> {
  const v = f.values(...MAIL_IN)
  const s = forum.settings.all
  const port = Number(v.inPort)
  if (!v.inHost) return void (await forum.settings.save(forum.sql, { inHost: '', inPassword: '' }))
  if (!/^[A-Za-z0-9.-]+$/.test(v.inHost)) return t('The mail server must be a name such as pop.example.com.')
  if (!Number.isInteger(port) || port < 1 || port > 65535) return t('The port must be a number, usually 995.')
  // Before the @ there is room for 64 characters, and the code needs up to 50.
  if (!validEmail(v.inAddress) || v.inAddress.includes('+') || v.inAddress.indexOf('@') > 14) return t('Fill in the address of the mailbox, with at most 14 characters before the @.')
  if (!v.inUser) return t('Fill in the username of the mailbox.')
  if ([s.mailFrom, ...(s.smtpUser.includes('@') ? [s.smtpUser] : [])].some((x) => x.toLowerCase() === v.inAddress.toLowerCase())) return t('Use a mailbox of its own, because everything in it is deleted after reading.')
  // A new server must not be sent the old server's password.
  const password = f.keep('inPassword') || (v.inHost === s.inHost ? s.inPassword : '')
  try {
    await testMailbox({ host: v.inHost, port, user: v.inUser, password })
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
  await forum.settings.save(forum.sql, { inHost: v.inHost, inPort: port, inUser: v.inUser, inAddress: v.inAddress, inPassword: password })
}
