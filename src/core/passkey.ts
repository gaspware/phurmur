import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'

// Passkeys and security keys: WebAuthn without attestation, because the forum doesn't care who made the key.

export const bytes = (text: string) => Buffer.from(text, 'base64url')
/** The kinds of keys that are accepted, by their COSE number: ECDSA on P-256, Ed25519 and RSA. */
export const ALGORITHMS = [-7, -8, -257]

export type Place = { origin: string }
export const rpId = ({ origin }: Place) => new URL(origin).hostname

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest()
const wrong = (what: string) => new Error(`The passkey answer is wrong: ${what}`)

/** What the browser signed. The challenge says which question of ours it answers. */
export function readClient(data: Buffer, type: 'webauthn.create' | 'webauthn.get', { origin }: Place): string {
  const client = JSON.parse(data.toString('utf8')) as Record<string, unknown>
  if (client.type !== type) throw wrong('type')
  if (client.origin !== origin || client.crossOrigin === true) throw wrong('origin')
  if (typeof client.challenge !== 'string' || !client.challenge) throw wrong('challenge')
  return client.challenge
}

function readAuthenticator(data: Buffer, place: Place) {
  if (data.length < 37) throw wrong('length')
  if (!data.subarray(0, 32).equals(sha256(Buffer.from(rpId(place))))) throw wrong('site')
  const flags = data[32]!
  if (!(flags & 1)) throw wrong('nobody was there')
  return { /** By fingerprint, face or PIN. */ verified: !!(flags & 4), hasKey: !!(flags & 64), counter: data.readUInt32BE(33) }
}

function readKey(spki: Buffer): KeyObject {
  const key = createPublicKey({ key: spki, format: 'der', type: 'spki' })
  const { asymmetricKeyType: type, asymmetricKeyDetails: about } = key
  const good = (type === 'ec' && about?.namedCurve === 'prime256v1') || type === 'ed25519' || (type === 'rsa' && (about?.modulusLength ?? 0) >= 2048)
  if (!good) throw wrong('kind of key')
  return key
}

/** Reads a new passkey. The browser hands over its public key in a form Node.js understands. */
export function readNew({ authenticator, publicKey }: { authenticator: Buffer; publicKey: Buffer }, place: Place) {
  const { hasKey, counter } = readAuthenticator(authenticator, place)
  if (!hasKey || authenticator.length < 55) throw wrong('no key')
  const length = authenticator.readUInt16BE(53)
  const id = authenticator.subarray(55, 55 + length)
  if (!length || length > 1023 || id.length !== length) throw wrong('name of the key')
  readKey(publicKey)
  return { id: id.toString('base64url'), counter }
}

/** Checks that a passkey signed our question. Returns its new counter, and whether the person unlocked it. */
export function checkAnswer(
  known: { publicKey: Buffer; counter: number }, { authenticator, client, signature }: Record<'authenticator' | 'client' | 'signature', Buffer>, place: Place,
) {
  const { verified, counter } = readAuthenticator(authenticator, place)
  const key = readKey(known.publicKey)
  const signed = Buffer.concat([authenticator, sha256(client)])
  if (!verify(key.asymmetricKeyType === 'ed25519' ? null : 'sha256', signed, key, signature)) throw wrong('signature')
  // Keys that count go up each time. One that doesn't is a copy. Those that are kept in step between devices stay at 0.
  if ((counter || known.counter) && counter <= known.counter) throw wrong('counter')
  return { verified, counter }
}
