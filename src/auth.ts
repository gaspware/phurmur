import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import type { Sql } from './db.ts'

export type Role = 'member' | 'moderator' | 'admin'
export type User = { id: string; username: string; role: Role }

export const SESSION_DAYS = 30

const derive = (password: string, salt: Buffer, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 32, { ...options, maxmem: 256 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  )

// The settings are stored with each hash, so they can be raised later.
const COST = { N: 2 ** 16, r: 8, p: 2 }

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, COST)
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join('$')
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, N, r, p, salt, key] = stored.split('$')
  if (kind !== 'scrypt' || !salt || !key) return false
  const expected = Buffer.from(key, 'base64')
  const actual = await derive(password, Buffer.from(salt, 'base64'), { N: Number(N), r: Number(r), p: Number(p) })
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

const noUserHash = hashPassword(randomBytes(16).toString('hex'))

/** Finds the user by username or email. Unknown names take as long as wrong passwords. */
export async function signIn(sql: Sql, name: string, password: string): Promise<User | null> {
  const [row] = await sql<(User & { password_hash: string | null })[]>`
    SELECT id, username, role, password_hash FROM users
    WHERE lower(username) = lower(${name}) OR lower(email) = lower(${name})
    LIMIT 1`
  const ok = await checkPassword(password, row?.password_hash ?? (await noUserHash))
  return row?.password_hash && ok ? { id: row.id, username: row.username, role: row.role } : null
}

const hashToken = (token: string) => createHash('sha256').update(token).digest()

export async function createSession(sql: Sql, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  await sql`DELETE FROM sessions WHERE expires_at < now()`
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (${hashToken(token)}, ${userId}, now() + ${SESSION_DAYS} * interval '1 day')`
  return token
}

export async function findSession(sql: Sql, token: string): Promise<User | null> {
  const [user] = await sql<User[]>`
    SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now()`
  return user ?? null
}

export async function endSession(sql: Sql, token: string): Promise<void> {
  await sql`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`
}

/** Compares two secrets without revealing how much of them matched. */
export const sameSecret = (a: string, b: string) => timingSafeEqual(hashToken(a), hashToken(b))
