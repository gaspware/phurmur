import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto'
import { postPublic } from './fetch-public.ts'

// Web Push: RFC 8291 says how a message is locked so only one browser can read it, and RFC 8292 how the forum says who sends it.

const b64 = (data: Uint8Array) => Buffer.from(data).toString('base64url')
/** The key pair of this forum. Browsers only take messages signed with the one they were told about. */
export type PushKeys = { public: string; private: string }

export function newPushKeys(): PushKeys {
  const { d, x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })
  return { public: b64(Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')])), private: d! }
}

export type Device = { endpoint: string; publicKey: Buffer; secret: Buffer }
/** Whether a browser can have sent this. */
export const goodDevice = ({ endpoint, publicKey, secret }: Device) =>
  endpoint.length <= 1000 && URL.canParse(endpoint) && new URL(endpoint).protocol === 'https:' && publicKey.length === 65 && publicKey[0] === 4 && secret.length === 16

/** Locks a message with a key made for it alone. Only the test gives its own key and salt. */
export function lock(text: string, { publicKey, secret }: Omit<Device, 'endpoint'>, fixed?: { key: Buffer; salt: Buffer }): Buffer {
  const own = createECDH('prime256v1')
  if (fixed) own.setPrivateKey(fixed.key)
  else own.generateKeys()
  const salt = fixed?.salt ?? randomBytes(16)
  const mine = own.getPublicKey()
  const shared = own.computeSecret(publicKey)
  const derive = (key: Buffer, salted: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync('sha256', key, salted, info, length))
  const ikm = derive(shared, secret, Buffer.concat([Buffer.from('WebPush: info\0'), publicKey, mine]), 32)
  const cipher = createCipheriv('aes-128-gcm', derive(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const head = Buffer.alloc(5)
  head.writeUInt32BE(4096)
  head[4] = mine.length
  // The 2 marks the last piece, and there is only one.
  return Buffer.concat([salt, head, mine, cipher.update(text, 'utf8'), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
}

export function pass(endpoint: string, origin: string, keys: PushKeys, now = Date.now()): string {
  const pub = Buffer.from(keys.public, 'base64url')
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: keys.private, x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } })
  const part = (value: object) => b64(Buffer.from(JSON.stringify(value)))
  const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: origin })}`
  return `vapid t=${text}.${b64(sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }))}, k=${keys.public}`
}

/** False when the browser is gone, so it can be forgotten. */
export async function push(device: Device, message: object, { origin, keys, topic, allow }: { origin: string; keys: PushKeys; topic?: string; allow?: (ip: string) => boolean }): Promise<boolean> {
  const status = await postPublic(device.endpoint, {
    body: lock(JSON.stringify(message), device), allow,
    headers: {
      authorization: pass(device.endpoint, origin, keys), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal',
      // One that waits for a browser that is off is replaced by the next about the same.
      ...(topic && { topic }),
    },
  })
  if (status === 404 || status === 410) return false
  if (status < 200 || status > 299) throw new Error(`The push service answered ${status}`)
  return true
}
