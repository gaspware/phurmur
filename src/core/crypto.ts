import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual, type ScryptOptions,
} from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { toBase32 } from './totp.ts'

const derive = (password: string, salt: Buffer, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 32, { ...options, maxmem: 256 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  )

// Stored with each hash, so the cost can be raised later.
const COST = { N: 2 ** 16, r: 8, p: 2 }

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, COST)
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join('$')
}

const nobody = hashPassword(randomBytes(16).toString('hex'))

/** Takes as long without a stored hash as with one, so timing doesn't reveal which names exist. */
export async function checkPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [kind, N, r, p, salt, key] = (stored ?? (await nobody)).split('$')
  if (kind !== 'scrypt' || !salt || !key || password.length > 200) return false
  const expected = Buffer.from(key, 'base64')
  const actual = await derive(password, Buffer.from(salt, 'base64'), { N: Number(N), r: Number(r), p: Number(p) })
  return timingSafeEqual(actual, expected) && !!stored
}

export const newToken = () => randomBytes(32).toString('base64url')
export const hashToken = (token: string) => createHash('sha256').update(token).digest()
/** Compares two secrets without revealing how much of them matched. */
export const sameSecret = (a: string, b: string) => timingSafeEqual(hashToken(a), hashToken(b))

export type Vault = { seal: (text: string) => string; open: (sealed: string) => string
  /** Proves later that the forum wrote this text. In small letters and numbers, so it fits in an email address. */
  mac: (text: string) => string
}

/** Encrypts secrets in the database with a key that is only on disk. */
export async function openVault(dataDir: string): Promise<Vault> {
  const file = join(dataDir, 'secret.key')
  await mkdir(dataDir, { recursive: true })
  await writeFile(file, randomBytes(32).toString('base64'), { flag: 'wx', mode: 0o600 }).catch((err) => {
    if (err.code !== 'EEXIST') throw err
  })
  const key = Buffer.from(await readFile(file, 'utf8'), 'base64')
  if (key.length !== 32) throw new Error(`${file} is damaged. Restore it from a backup.`)
  const signing = createHmac('sha256', key).update('mac').digest()
  return {
    mac: (text) => toBase32(createHmac('sha256', signing).update(text).digest()).toLowerCase(),
    seal(text) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
    },
    /** Empty when the key has changed, so the forum still starts and the admin can type it again. */
    open(sealed) {
      try {
        const raw = Buffer.from(sealed, 'base64')
        const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
        decipher.setAuthTag(raw.subarray(12, 28))
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
      } catch {
        return ''
      }
    },
  }
}
