import { randomBytes } from 'node:crypto'
import { serve } from '@hono/node-server'
import { createApp } from './app.tsx'
import { loadConfig } from './config.ts'
import { connect, migrate } from './db.ts'
import { hasUsers } from './setup.ts'

const config = loadConfig(process.env)
const sql = connect(config.databaseUrl)

const applied = await migrate(sql)
if (applied.length) console.log(`Database updated: ${applied.join(', ')}`)

// Only someone who can read this log can claim a new forum.
const setupCode = randomBytes(9).toString('base64url')
if (!(await hasUsers(sql))) {
  console.log(`\nThis forum has no admin yet.\n  Open:       ${config.origin}/setup\n  Setup code: ${setupCode}\n`)
}

const app = createApp({ config, sql, setupCode })
const server = serve({ fetch: app.fetch, port: config.port }, () =>
  console.log(`Phurmur is running at ${config.origin} (port ${config.port})`),
)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(async () => {
      await sql.end({ timeout: 5 })
      process.exit(0)
    })
  })
}
