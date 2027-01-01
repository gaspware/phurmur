import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import type { Config } from '../src/config.ts'
import { Forum } from '../src/core/forum.ts'
import { connect } from '../src/db/client.ts'
import { createApp } from '../src/web/app.tsx'

const server = process.env.TEST_DATABASE_URL ?? 'postgres://phurmur:phurmur@localhost:5432/postgres'
export const ORIGIN = 'http://forum.test'
export const SETUP_CODE = 'test-setup-code'
export const PASSWORD = 'correct horse battery'

/** An empty database and data folder of its own, removed by close(). */
export async function testConfig(): Promise<{ config: Config; close: () => Promise<void> }> {
  const name = `phurmur_test_${randomBytes(6).toString('hex')}`
  const admin = connect(server, { max: 1 })
  await admin.unsafe(`CREATE DATABASE ${name}`)
  const url = new URL(server)
  url.pathname = `/${name}`
  const dataDir = await mkdtemp(join(tmpdir(), 'phurmur-'))
  return {
    config: { origin: ORIGIN, databaseUrl: url.href, port: 0, trustProxy: true, dataDir, backupDir: join(dataDir, 'backups'), skipBackup: false, safeMode: false },
    close: async () => {
      await admin.unsafe(`DROP DATABASE ${name}`)
      await admin.end()
      await rm(dataDir, { recursive: true, force: true })
    },
  }
}

let nextAddress = 1

/** A running forum with visitors to use it. Errors that a test expects are kept in errors. */
export async function testForum({ setUp = true } = {}) {
  const place = await testConfig()
  const forum = await Forum.open(place.config)
  const errors: string[] = []
  forum.report = (source, err) => {
    errors.push(`${source}: ${err instanceof Error ? err.message : err}`)
    void forum.log(source, String(err))
  }
  // Most tests are about something else than waiting for a moderator.
  // Nor do they ask the internet for new versions or what is behind a link.
  await forum.settings.save(forum.sql, { approveFirst: 0, newcomerPerHour: 1000, checkVersion: false, linkPreviews: false })
  const http = serve({ fetch: createApp(forum, SETUP_CODE).fetch, port: 0 })
  await new Promise((resolve) => http.once('listening', resolve))
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`

  /** A browser with its own cookies and address. */
  const visitor = () => {
    const cookies = new Map<string, string>()
    const ip = `192.0.2.${nextAddress++}`
    const send = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(base + path, {
        redirect: 'manual',
        ...init,
        headers: {
          cookie: [...cookies].map((c) => c.join('=')).join('; '), origin: ORIGIN, 'x-forwarded-for': ip,
          ...(init.headers as Record<string, string>),
        },
      })
      for (const line of res.headers.getSetCookie()) {
        const [pair, ...rest] = line.split(';')
        const at = pair!.indexOf('=')
        if (rest.some((r) => r.trim() === 'Max-Age=0')) cookies.delete(pair!.slice(0, at))
        else cookies.set(pair!.slice(0, at), pair!.slice(at + 1))
      }
      return { status: res.status, location: res.headers.get('location'), headers: res.headers, text: await res.text() }
    }
    /** What the forum tells an open page. next waits for the next news, and is null when the forum ended it. */
    const live = async (query = '') => {
      const end = new AbortController()
      const res = await fetch(`${base}/live${query}`, { signal: end.signal, headers: { cookie: [...cookies].map((c) => c.join('=')).join('; '), 'x-forwarded-for': ip } })
      const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader()
      let text = ''
      return {
        status: res.status,
        end: () => end.abort(),
        next: async (): Promise<{ messages?: number; notifications?: number; last: number } | null> => {
          for (;;) {
            const found = /data: (.*)\n\n/.exec(text)
            if (found) {
              text = text.slice(found.index + found[0].length)
              return JSON.parse(found[1]!)
            }
            const part = await reader!.read()
            if (part.done) return null
            text += part.value
          }
        },
      }
    }
    const post = (path: string, fields: Record<string, string> = {}, headers: Record<string, string> = {}) =>
      send(path, { method: 'POST', body: new URLSearchParams(fields), headers })
    return {
      get: (path: string) => send(path),
      post, live, send,
      upload: (path: string, file: Uint8Array, name = 'extension.zip', field = 'file', more: Record<string, string> = {}) => {
        const body = new FormData()
        for (const [key, value] of Object.entries(more)) body.set(key, value)
        body.set(field, new File([file as Uint8Array<ArrayBuffer>], name))
        return send(path, { method: 'POST', body })
      },
      signIn: (name: string) => post('/sign-in', { name, password: PASSWORD }),
    }
  }

  const { sql } = forum
  /** A confirmed member, signed in. */
  const member = async (username: string, group?: string) => {
    const { createUser } = await import('../src/members/queries.ts')
    const id = (await createUser(sql, { username, email: `${username}@example.com`, password: PASSWORD, confirmed: true }))!
    if (group) await sql`INSERT INTO user_groups SELECT ${id}, id FROM groups WHERE name = ${group}`
    const v = visitor()
    await v.signIn(username)
    return Object.assign(v, { id })
  }

  if (setUp) await forum.setUp({ name: 'Test forum', username: 'ada', email: 'ada@example.com', password: PASSWORD })
  const admin = visitor()
  if (setUp) await admin.signIn('ada')

  return {
    forum, sql, visitor, member, admin, errors,
    /** The messages waiting to be sent, oldest first. */
    outbox: async () => (await sql<{ data: { to: string; subject: string; text: string; unsubscribe?: string; replyTo?: string } }[]>`
      SELECT data FROM jobs WHERE name = 'mail' ORDER BY id`).map((r) => r.data),
    close: async () => {
      await new Promise((resolve) => {
        http.close(resolve)
        if ('closeAllConnections' in http) http.closeAllConnections()
      })
      await forum.close()
      await place.close()
    },
  }
}
export type TestForum = Awaited<ReturnType<typeof testForum>>
