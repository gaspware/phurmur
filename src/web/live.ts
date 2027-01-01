import { streamSSE } from 'hono/streaming'
import { visibleTopic } from '../forum/access.ts'
import { lastShown } from '../forum/queries.ts'
import { countNotices } from '../members/notices.ts'
import { countNew, findConversation } from '../messages/queries.ts'
import type { App, Web } from './context.tsx'

/** Shorter than the minute after which most proxies cut a quiet connection. */
const BEAT = 25_000
/** After this the browser connects again, and who they are and what they may see is checked again. */
const LONGEST = 10 * 60_000

/** For public/live.js: how much is new, each time that changes. What is new is then read from the page itself. */
export function liveRoute(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum
  app.get('/live', async (c) => {
    const { user } = c.var.who
    const id = (name: string) => (/^[1-9]\d{0,17}$/.test(c.req.query(name) ?? '') ? c.req.query(name)! : null)
    const topicId = id('topic')
    const conversationId = id('conversation')
    if (!user && !topicId) return c.body(null, 204)
    if (topicId && !(await visibleTopic(forum, c, topicId))) return c.body(null, 204)
    const state = async () => ({
      ...(user && { messages: await countNew(sql, user.id), notifications: await countNotices(sql, user.id, web.viewable(c)) }),
      last: topicId ? await lastShown(sql, topicId) : user && conversationId ? (await findConversation(sql, conversationId, user.id))?.lastNumber ?? 0 : 0,
    })

    let changed = true
    let ended = false
    let wake = () => {}
    const leave = forum.live.join(user?.id ?? web.address(c), {
      userId: user?.id ?? null, topicId,
      wake: (end) => {
        changed = true
        ended ||= !!end
        wake()
      },
    })
    // 204 tells the browser not to try again.
    if (!leave) return c.body(null, 204)
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      stream.onAbort(() => {
        ended = true
        wake()
      })
      const until = Date.now() + LONGEST
      let told = ''
      try {
        while (!ended && Date.now() < until) {
          if (changed) {
            changed = false
            const now = JSON.stringify(await state())
            if (now !== told) await stream.writeSSE({ data: (told = now) })
          } else await stream.write(': still here\n\n')
          if (changed || ended) continue
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, BEAT)
            wake = () => {
              clearTimeout(timer)
              resolve()
            }
          })
        }
      } finally {
        leave()
      }
    }, async (err) => forum.report('live', err))
  })
}
