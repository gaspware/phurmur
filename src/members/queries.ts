import type { Group } from '../core/permissions.ts'
import { hashPassword, hashToken, newToken } from '../core/crypto.ts'
import type { Db, Sql } from '../db/client.ts'
import type { Member } from '../extensions/api.ts'
import { log } from '../moderation/queries.ts'
import { hasTwoStep } from './two-step.ts'

export const SESSION_DAYS = 30
/** Letters and numbers of any language, - and _. */
const alphabets = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u]
/** Letters from two alphabets, or unusual forms of ordinary ones, can look just like someone else's name. */
export const validUsername = (name: string) => /^[\p{L}\p{N}_-]{2,30}$/u.test(name) && name === name.normalize('NFKC') && alphabets.filter((a) => a.test(name)).length < 2
export const validEmail = (email: string) => email.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+$/.test(email)
export const validPassword = (password: string) => password.length >= 12 && password.length <= 200

export type SessionUser = Member & { email: string; hasPassword: boolean; showOnline: boolean; groups: string[]; seenAt: Date
  /** When they last showed who they are in this session. */
  provedAt: Date
  twoStep: boolean; messagesFrom: 'all' | 'staff'
  emailAbout: 'all' | 'mentions' | 'none'; autoFollow: boolean; summary: 'none' | 'daily' | 'weekly'
  /** Null follows the forum. */
  language: string | null
  /** Null when not suspended. */
  suspended: { until: Date; reason: string } | null
  /** Warnings the member hasn't said they have read. */
  warnings: number
}
export type Account = Member & { email: string; confirmed: boolean; language: string | null; passwordHash: string | null }

export async function findMember(db: Db, by: { id: string } | { username: string }): Promise<Member | null> {
  const [row] = await db<Member[]>`
    SELECT id, username, created_at AS "createdAt", '/uploads/' || avatar AS avatar FROM users
    WHERE email_confirmed_at IS NOT NULL AND ${'id' in by ? db`id = ${by.id}` : db`lower(username) = lower(${by.username})`}`
  return row ?? null
}

/** The members in any of these groups, by name, without those who are suspended. */
export const membersOf = (db: Db, groups: Group[]) => db<Member[]>`
  SELECT id, username, created_at AS "createdAt", '/uploads/' || avatar AS avatar FROM users u
  WHERE email_confirmed_at IS NOT NULL AND (suspended_until IS NULL OR suspended_until < now())
    AND (${groups.some((g) => g.system === 'members')} OR EXISTS (SELECT 1 FROM user_groups x WHERE x.user_id = u.id AND x.group_id = ANY (${groups.map((g) => g.id)}::bigint[])))
  ORDER BY lower(username) LIMIT 200`

/** Finds an account by id, email, or by what someone typed as their name when signing in. */
export async function findAccount(db: Db, by: { id: string } | { email: string } | { name: string }): Promise<Account | null> {
  const where = 'id' in by ? db`id = ${by.id}`
    : 'email' in by ? db`lower(email) = lower(${by.email})`
    // A username can't contain @, so only one of the two can match.
    : db`lower(username) = lower(${by.name}) OR lower(email) = lower(${by.name})`
  const [row] = await db<Account[]>`
    SELECT id, username, created_at AS "createdAt", '/uploads/' || avatar AS avatar, email, language, email_confirmed_at IS NOT NULL AS confirmed,
      password_hash AS "passwordHash"
    FROM users WHERE ${where} LIMIT 1`
  return row ?? null
}

export const usernameTaken = async (db: Db, username: string) =>
  (await db`SELECT 1 FROM users WHERE lower(username) = lower(${username}) UNION ALL SELECT 1 FROM old_usernames WHERE username = lower(${username})`).length > 0

/** Creates an account. Null when the username or email was taken in the meantime. */
export async function createUser(
  db: Db, input: { username: string; email: string; password: string | null; confirmed: boolean },
): Promise<string | null> {
  const hash = input.password === null ? null : await hashPassword(input.password)
  const [row] = await db<{ id: string }[]>`
    INSERT INTO users (username, email, password_hash, email_confirmed_at)
    SELECT ${input.username}, ${input.email}, ${hash}, ${input.confirmed ? new Date() : null}::timestamptz
    WHERE NOT EXISTS (SELECT 1 FROM old_usernames WHERE username = lower(${input.username}))
    ON CONFLICT DO NOTHING RETURNING id`
  return row?.id ?? null
}

export async function setPassword(sql: Sql, userId: string, password: string) {
  const hash = await hashPassword(password)
  await sql.begin(async (tx) => {
    // A reset link reached the person by email, so it confirms the address too.
    await tx`UPDATE users SET password_hash = ${hash}, email_confirmed_at = coalesce(email_confirmed_at, now()) WHERE id = ${userId}`
    await tx`DELETE FROM sessions WHERE user_id = ${userId}`
    await tx`DELETE FROM tokens WHERE user_id = ${userId}`
  })
}

// Changing who you are

const RENAME_DAYS = 30
/** When a member can change their username again. Null: now. */
export const mayRenameAt = async (db: Db, userId: string) => (await db<{ at: Date | null }[]>`
  SELECT max(changed_at) + ${RENAME_DAYS} * interval '1 day' AS at FROM old_usernames WHERE user_id = ${userId} HAVING max(changed_at) > now() - ${RENAME_DAYS} * interval '1 day'`)[0]?.at ?? null

/** Gives a member another username, and keeps the old one for them. False when someone else has or had it. */
export const changeUsername = (sql: Sql, actorId: string, member: { id: string; username: string }, username: string): Promise<boolean> => sql.begin(async (tx) => {
  if (member.username === username) return true
  await tx`SELECT pg_advisory_xact_lock(7340003)`
  const taken = await tx`SELECT 1 FROM users WHERE lower(username) = lower(${username}) AND id <> ${member.id}
    UNION ALL SELECT 1 FROM old_usernames WHERE username = lower(${username}) AND user_id <> ${member.id}`
  if (taken.length) return false
  await tx`UPDATE users SET username = ${username} WHERE id = ${member.id}`
  if (username.toLowerCase() !== member.username.toLowerCase()) {
    await tx`DELETE FROM old_usernames WHERE username = lower(${username})`
    await tx`INSERT INTO old_usernames (username, user_id) VALUES (lower(${member.username}), ${member.id}) ON CONFLICT (username) DO UPDATE SET changed_at = now()`
  }
  await log(tx, { actorId, action: 'rename', subject: username, detail: `${member.username} → ${username}`, userId: member.id })
  return true
})
/** The member who used this name before. */
export const findRenamed = async (db: Db, username: string) => (await db<{ username: string }[]>`
  SELECT u.username FROM old_usernames o JOIN users u ON u.id = o.user_id WHERE o.username = lower(${username})`)[0]?.username ?? null

/** Gives a member another email address. False when it belongs to someone else. */
export const changeEmail = (sql: Sql, userId: string, email: string): Promise<boolean> => sql.begin(async (tx) => {
  // The address is proven, so an unfinished sign-up with it gives way.
  await tx`DELETE FROM users WHERE lower(email) = lower(${email}) AND email_confirmed_at IS NULL AND id <> ${userId}`
  if ((await tx`SELECT 1 FROM users WHERE lower(email) = lower(${email}) AND id <> ${userId}`).length) return false
  await tx`UPDATE users SET email = ${email} WHERE id = ${userId}`
  // Links that went to the old address stop working.
  await tx`DELETE FROM tokens WHERE user_id = ${userId} AND purpose IN ('reset', 'email')`
  return true
})

// Sessions

export async function createSession(db: Db, userId: string): Promise<string> {
  const token = newToken()
  await db`INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (${hashToken(token)}, ${userId}, now() + ${SESSION_DAYS} * interval '1 day')`
  return token
}

const sessionUser = async (db: Db, from: ReturnType<Db>) => {
  const [row] = await db<(Omit<SessionUser, 'suspended'> & { until: Date | null; reason: string | null })[]>`
    SELECT u.id, u.username, u.email, u.created_at AS "createdAt", '/uploads/' || u.avatar AS avatar, u.password_hash IS NOT NULL AS "hasPassword",
      u.show_online AS "showOnline", u.email_about AS "emailAbout", u.auto_follow AS "autoFollow", u.summary, u.language, s.last_seen_at AS "seenAt",
      s.proved_at AS "provedAt", ${hasTwoStep(db)} AS "twoStep", u.messages_from AS "messagesFrom",
      CASE WHEN u.suspended_until > now() THEN u.suspended_until END AS until, u.suspended_reason AS reason,
      (SELECT count(*)::int FROM warnings WHERE user_id = u.id AND seen_at IS NULL) AS warnings,
      ARRAY(SELECT group_id FROM user_groups WHERE user_id = u.id) AS groups
    FROM ${from}`
  if (!row) return null
  const { until, reason, ...user } = row
  return { ...user, suspended: until && { until, reason: reason ?? '' } }
}
export async function findSession(db: Db, token: string): Promise<SessionUser | null> {
  const user = await sessionUser(db, db`sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now()`)
  if (!user) return null
  if (user.seenAt.getTime() < Date.now() - 5 * 60_000) {
    await db`UPDATE sessions SET last_seen_at = now() WHERE token_hash = ${hashToken(token)}`
  }
  return user
}
/** The same for a member who isn't on a page now, such as one who answers by email. */
export const findPerson = (db: Db, id: string): Promise<SessionUser | null> =>
  sessionUser(db, db`users u CROSS JOIN (SELECT u2.created_at AS last_seen_at, u2.created_at AS proved_at FROM users u2 WHERE u2.id = ${id}) s WHERE u.id = ${id} AND u.email_confirmed_at IS NOT NULL`)

export const endSession = (db: Db, token: string) => db`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`

// Links that work once

type Purpose = 'confirm' | 'reset' | 'outside' | 'second' | 'passkey' | 'email'
export type Token<T> = { userId: string | null; data: T }

export async function createToken(db: Db, purpose: Purpose, minutes: number, userId: string | null, data: object = {}) {
  const token = newToken()
  await db`INSERT INTO tokens (token_hash, purpose, user_id, data, expires_at)
    VALUES (${hashToken(token)}, ${purpose}, ${userId}, ${db.json(data as any)}, now() + ${minutes} * interval '1 minute')`
  return token
}
export async function findToken<T = unknown>(db: Db, purpose: Purpose, token: string): Promise<Token<T> | null> {
  const [row] = await db<Token<T>[]>`SELECT user_id AS "userId", data FROM tokens
    WHERE token_hash = ${hashToken(token)} AND purpose = ${purpose} AND expires_at > now()`
  return row ?? null
}
/** Uses the link up. Null when it is unknown, too old or already used. */
export async function takeToken<T = unknown>(db: Db, purpose: Purpose, token: string): Promise<Token<T> | null> {
  const [row] = await db<Token<T>[]>`DELETE FROM tokens
    WHERE token_hash = ${hashToken(token)} AND purpose = ${purpose} AND expires_at > now()
    RETURNING user_id AS "userId", data`
  return row ?? null
}

/** Runs every hour. Unconfirmed sign-ups go after three days, which frees the username. */
export async function cleanUp(sql: Sql) {
  await sql`DELETE FROM sessions WHERE expires_at < now()`
  await sql`DELETE FROM tokens WHERE expires_at < now()`
  await sql`DELETE FROM users WHERE email_confirmed_at IS NULL AND created_at < now() - interval '3 days'`
  await sql`DELETE FROM drafts WHERE updated_at < now() - interval '90 days'`
  await sql`DELETE FROM topic_reads WHERE read_at < now() - interval '180 days'`
  await sql`DELETE FROM notifications WHERE created_at < now() - interval '180 days' OR seen_at < now() - interval '60 days'`
  await sql`DELETE FROM mail_received WHERE at < now() - interval '90 days'`
  await sql`DELETE FROM jobs WHERE run_at < now() - interval '30 days'`
  await sql`DELETE FROM log WHERE at < now() - interval '30 days'`
}

export const hasUsers = async (db: Db) => (await db`SELECT 1 FROM users LIMIT 1`).length > 0

// For blocks

export const memberCounts = async (db: Db) =>
  (await db<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE email_confirmed_at IS NOT NULL`)[0]!.n

export const newMembers = (db: Db, limit: number) => db<Member[]>`
  SELECT id, username, created_at AS "createdAt", '/uploads/' || avatar AS avatar FROM users WHERE email_confirmed_at IS NOT NULL ORDER BY id DESC LIMIT ${limit}`

/** Members seen in the last 15 minutes. Those who hide it aren't counted either. */
/** Members whose name starts with this, shortest first. */
export const suggestMembers = (db: Db, start: string) => db<{ name: string; avatar: string | null }[]>`
  SELECT username AS name, '/uploads/' || avatar AS avatar FROM users
  WHERE starts_with(lower(username), ${start.toLowerCase()}) AND email_confirmed_at IS NOT NULL
  ORDER BY length(username), lower(username) LIMIT 6`

export async function onlineMembers(db: Db, limit: number): Promise<{ shown: string[]; total: number }> {
  const rows = await db<{ username: string; total: number }[]>`
    SELECT u.username, count(*) OVER ()::int AS total FROM users u
    WHERE u.show_online AND EXISTS (
      SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.expires_at > now() AND s.last_seen_at > now() - interval '15 minutes')
    ORDER BY lower(u.username) LIMIT ${limit}`
  return { shown: rows.map((r) => r.username), total: rows[0]?.total ?? 0 }
}
