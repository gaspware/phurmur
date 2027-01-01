import type { Forum } from '../core/forum.ts'
import { t } from '../core/i18n.ts'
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
