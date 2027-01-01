import { randomBytes } from 'node:crypto'
import { hashToken, type Vault } from '../core/crypto.ts'
import { matchCode, toBase32 } from '../core/totp.ts'
import type { Db, Sql } from '../db/client.ts'

export type Passkey = { id: string; name: string; createdAt: Date; usedAt: Date | null }
export type TwoStep = { app: boolean; passkeys: Passkey[]; codes: number }

/** With an app or a passkey, a password alone is no longer enough. Table u is users. */
export const hasTwoStep = (db: Db) => db`(u.totp_secret IS NOT NULL OR EXISTS (SELECT 1 FROM passkeys WHERE user_id = u.id))`

export async function twoStepOf(db: Db, userId: string): Promise<TwoStep> {
  const [row] = await db<{ app: boolean; codes: number }[]>`
    SELECT totp_secret IS NOT NULL AS app, (SELECT count(*)::int FROM recovery_codes WHERE user_id = u.id) AS codes FROM users u WHERE id = ${userId}`
  const passkeys = await db<Passkey[]>`SELECT id, name, created_at AS "createdAt", used_at AS "usedAt" FROM passkeys WHERE user_id = ${userId} ORDER BY created_at`
  return { app: !!row?.app, codes: row?.codes ?? 0, passkeys }
}
export const needsSecond = async (db: Db, userId: string) => (await db`SELECT 1 FROM users u WHERE id = ${userId} AND ${hasTwoStep(db)}`).length > 0

/** Uses up a code from the app or a recovery code. */
export async function takeCode(db: Db, vault: Vault, userId: string, typed: string): Promise<'app' | 'recovery' | null> {
  const code = typed.replace(/[\s-]/g, '').toUpperCase()
  if (/^\d{6}$/.test(code)) {
    const [row] = await db<{ secret: string | null }[]>`SELECT totp_secret AS secret FROM users WHERE id = ${userId}`
    const secret = row?.secret && vault.open(row.secret)
    const step = secret ? matchCode(secret, code) : null
    if (step === null) return null
    return (await db`UPDATE users SET totp_step = ${step} WHERE id = ${userId} AND totp_step < ${step}`).count ? 'app' : null
  }
  if (!/^[A-Z2-7]{16}$/.test(code)) return null
  return (await db`DELETE FROM recovery_codes WHERE user_id = ${userId} AND code_hash = ${hashToken(code)}`).count ? 'recovery' : null
}

/** Ten new recovery codes. The old ones stop working. */
export async function newCodes(sql: Sql, userId: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, () => toBase32(randomBytes(10)))
  await sql.begin(async (tx) => {
    await tx`DELETE FROM recovery_codes WHERE user_id = ${userId}`
    await tx`INSERT INTO recovery_codes (user_id, code_hash) SELECT ${userId}, * FROM unnest(${codes.map(hashToken)}::bytea[])`
  })
  return codes.map((code) => code.match(/.{4}/g)!.join('-'))
}

export const setApp = (db: Db, userId: string, sealed: string, step: number) => db`UPDATE users SET totp_secret = ${sealed}, totp_step = ${step} WHERE id = ${userId}`

/** Takes away one way, and the recovery codes when it was the last. */
export const removeWay = (sql: Sql, userId: string, way: 'app' | { passkey: string } | 'all') => sql.begin(async (tx) => {
  if (way === 'app' || way === 'all') await tx`UPDATE users SET totp_secret = NULL WHERE id = ${userId}`
  if (way !== 'app') await tx`DELETE FROM passkeys WHERE user_id = ${userId} ${way === 'all' ? tx`` : tx`AND id = ${way.passkey}`}`
  await tx`DELETE FROM recovery_codes WHERE user_id = ${userId} AND NOT EXISTS (SELECT 1 FROM users u WHERE id = ${userId} AND ${hasTwoStep(tx)})`
})
