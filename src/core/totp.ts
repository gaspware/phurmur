import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// Codes from an app, as in RFC 6238: SHA-1, six digits, a new one every 30 seconds.

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function toBase32(data: Uint8Array): string {
  let out = ''
  let bits = 0
  let value = 0
  for (const byte of data) {
    value = (value << 8) | byte
    for (bits += 8; bits >= 5; bits -= 5) out += LETTERS[(value >>> (bits - 5)) & 31]
    value &= 0xff
  }
  return bits ? out + LETTERS[(value << (5 - bits)) & 31] : out
}
function fromBase32(text: string): Buffer {
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const letter of text) {
    value = ((value << 5) | LETTERS.indexOf(letter)) & 0xfff
    bits += 5
    if (bits >= 8) out.push((value >>> (bits -= 8)) & 0xff)
  }
  return Buffer.from(out)
}

export const newSecret = () => toBase32(randomBytes(20))
export const stepAt = (ms: number) => Math.floor(ms / 30_000)
export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', fromBase32(secret)).update(counter).digest()
  const at = mac[19]! & 15
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
/** The time step a code belongs to, or null. One step early or late is fine, because clocks differ. */
export function matchCode(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null
  for (const step of [0, -1, 1].map((n) => stepAt(now) + n)) {
    if (timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) return step
  }
  return null
}
export const otpAddress = (site: string, member: string, secret: string) => {
  // A colon separates the two, so neither may have one.
  const clean = (text: string) => encodeURIComponent(text.replaceAll(':', ' '))
  return `otpauth://totp/${clean(site)}:${clean(member)}?secret=${secret}&issuer=${clean(site)}`
}
