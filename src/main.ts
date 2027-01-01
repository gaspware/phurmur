import { randomBytes } from 'node:crypto'
import { serve } from '@hono/node-server'
import { loadConfig } from './config.ts'
import { Forum } from './core/forum.ts'
import { hasUsers } from './members/queries.ts'
import { createApp } from './web/app.tsx'

const config = loadConfig(process.env)
const forum = await Forum.open(config)
// Mostly from extensions that forget to catch an error in a timer. Node.js would stop the forum.
process.on('unhandledRejection', (err) => forum.report('unhandled', err))
if (config.safeMode) console.log('Safe mode: extensions are off and passwords always work.')

// Only someone who can read this log can claim a new forum.
const setupCode = randomBytes(9).toString('base64url')
if (!(await hasUsers(forum.sql))) {
  console.log(`\nThis forum has no admin yet.\n  Open:       ${config.origin}/setup\n  Setup code: ${setupCode}\n`)
}

// Node.js gives a request five minutes, which is too short for uploading a large backup.
const server = serve({ fetch: createApp(forum, setupCode).fetch, port: config.port, serverOptions: { requestTimeout: 60 * 60_000 } }, () =>
  console.log(`Phurmur is running at ${config.origin} (port ${config.port})`),
)
forum.jobs.start()
forum.restart = () => process.kill(process.pid, 'SIGTERM')

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    forum.live.close()
    server.close(async () => {
      await forum.close()
      process.exit(0)
    })
    // Browsers keep connections open for a while; don't wait for them.
    if ('closeIdleConnections' in server) server.closeIdleConnections()
  })
}
