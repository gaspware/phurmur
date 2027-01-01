import { createTransport } from 'nodemailer'
import type { Settings } from './settings.ts'

export type Mail = { to: string; subject: string; text: string
  /** Where the reader, or their mail program, stops messages of this kind. */
  unsubscribe?: string
  /** Where an answer goes. */
  replyTo?: string
}

export const mailReady = (s: Settings) => !!(s.smtpHost && s.mailFrom)

/** Sends one message now. Use the "mail" job unless someone is waiting for the answer. */
export async function sendMail(s: Settings, { unsubscribe, to, ...mail }: Mail): Promise<void> {
  if (!mailReady(s)) throw new Error('Email sending is not set up')
  const transport = createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpPort === 465,
    // Never send a password or a sign-in link unencrypted to another machine.
    requireTLS: s.smtpPort !== 465 && !['localhost', '127.0.0.1'].includes(s.smtpHost),
    auth: s.smtpUser ? { user: s.smtpUser, pass: s.smtpPassword } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  })
  try {
    await transport.sendMail({ from: { name: s.name, address: s.mailFrom }, ...mail,
      // As an object, so it is one address and never read as a list.
      to: { name: '', address: to },
      // Out-of-office programs don't answer these.
      headers: { 'Auto-Submitted': 'auto-generated', ...(unsubscribe && { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }) },
    })
  } finally {
    transport.close()
  }
}
