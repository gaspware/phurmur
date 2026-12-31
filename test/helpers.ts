import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { createApp } from '../src/app.tsx'
import { connect, migrate } from '../src/db.ts'

const server = process.env.TEST_DATABASE_URL ?? 'postgres://phurmur:phurmur@localhost:5432/postgres'
export const ORIGIN = 'http://forum.test'
export const SETUP_CODE = 'test-setup-code'
export const PASSWORD = 'correct horse battery'

/** An empty database of its own, removed by close(). */
export async function testDatabase() {
  const name = `phurmur_test_${randomBytes(6).toString('hex')}`
  const admin = connect(server)
  await admin.unsafe(`CREATE DATABASE ${name}`)
  const url = new URL(server)
  url.pathname = `/${name}`
  const sql = connect(url.href)
  return {
    sql,
    close: async () => {
      await sql.end()
      await admin.unsafe(`DROP DATABASE ${name}`)
      await admin.end()
    },
  }
}

export async function testForum() {
  const db = await testDatabase()
  await migrate(db.sql)
  const config = { origin: ORIGIN, databaseUrl: '', port: 0, trustProxy: true }
  const app = createApp({ config, sql: db.sql, setupCode: SETUP_CODE })
  const http = serve({ fetch: app.fetch, port: 0 })
  await new Promise((resolve) => http.once('listening', resolve))
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`

  /** A browser with its own cookie and address. */
  const visitor = (ip = '192.0.2.1') => {
    let cookie = ''
    const send = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(base + path, {
        redirect: 'manual',
        ...init,
        headers: { cookie, origin: ORIGIN, 'x-forwarded-for': ip, ...(init.headers as Record<string, string>) },
      })
      const set = res.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]!
      return { status: res.status, location: res.headers.get('location'), headers: res.headers, text: await res.text() }
    }
    return {
      get: (path: string) => send(path),
      post: (path: string, fields: Record<string, string> = {}, headers: Record<string, string> = {}) =>
        send(path, { method: 'POST', body: new URLSearchParams(fields), headers }),
    }
  }

  return {
    sql: db.sql,
    visitor,
    close: async () => {
      await new Promise((resolve) => {
        http.close(resolve)
        if ('closeAllConnections' in http) http.closeAllConnections()
      })
      await db.close()
    },
  }
}

export const setupFields = {
  code: SETUP_CODE, forumName: 'Test forum', username: 'Ada', email: 'ada@example.com', password: PASSWORD,
}
