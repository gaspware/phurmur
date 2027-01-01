import type { Forum } from '../core/forum.ts'
import { hashToken } from '../core/crypto.ts'
import { goodDevice, newPushKeys, push, type Device, type PushKeys } from '../core/push.ts'
import type { Db } from '../db/client.ts'

/** What public/sw.js shows. One with the same tag replaces the one before. */
export type PushMessage = { title: string; body?: string; path: string; tag?: string }
/** More than anyone has. The oldest goes when there is another. */
const MOST = 20

export const countDevices = async (db: Db, userId: string) => (await db<{ n: number }[]>`SELECT count(*)::int AS n FROM push_devices WHERE user_id = ${userId}`)[0]!.n

/** Sends notifications to browsers that aren't open. */
export class Devices {
  #making: Promise<void> | undefined
  constructor(private forum: Forum) {}
  /** Which addresses may be reached. Only the test changes it. */
  allow: ((ip: string) => boolean) | undefined

  /** Made the first time someone needs them. */
  async keys(): Promise<PushKeys> {
    const { settings, sql } = this.forum
    // Only once, also when two ask at the same moment.
    if (!settings.all.pushKeys) await (this.#making ??= settings.save(sql, { pushKeys: JSON.stringify(newPushKeys()) }).finally(() => (this.#making = undefined)))
    return JSON.parse(settings.all.pushKeys)
  }

  async add(userId: string, session: string, device: Device): Promise<boolean> {
    if (!goodDevice(device)) return false
    const { sql } = this.forum
    // The same browser can have belonged to someone else before.
    await sql`INSERT INTO push_devices (user_id, session_hash, endpoint, public_key, secret)
      VALUES (${userId}, ${hashToken(session)}, ${device.endpoint}, ${device.publicKey}, ${device.secret})
      ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, session_hash = excluded.session_hash, public_key = excluded.public_key, secret = excluded.secret`
    await sql`DELETE FROM push_devices WHERE user_id = ${userId} AND id NOT IN (SELECT id FROM push_devices WHERE user_id = ${userId} ORDER BY id DESC LIMIT ${MOST})`
    return true
  }
  remove = (userId: string, endpoint: string) => this.forum.sql`DELETE FROM push_devices WHERE user_id = ${userId} AND endpoint = ${endpoint}`

  /** To every browser of a member, or only one. One that fails doesn't keep the others from getting it. */
  async tell(userId: string, message: PushMessage, only?: string) {
    const { sql, config } = this.forum
    const devices = await sql<(Device & { id: string })[]>`SELECT d.id, d.endpoint, d.public_key AS "publicKey", d.secret FROM push_devices d
      JOIN sessions s ON s.token_hash = d.session_hash WHERE d.user_id = ${userId} AND s.expires_at > now() ${only ? sql`AND d.endpoint = ${only}` : sql``}`
    if (!devices.length) return
    const keys = await this.keys()
    await Promise.all(devices.map(async (device) => {
      try {
        if (!(await push(device, message, { origin: config.origin, keys, allow: this.allow }))) await sql`DELETE FROM push_devices WHERE id = ${device.id}`
      } catch (err) {
        this.forum.report('push', err)
      }
    }))
  }
}
