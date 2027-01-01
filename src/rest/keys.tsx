import { hashToken, newToken } from '../core/crypto.ts'
import { t } from '../core/i18n.ts'
import type { Db } from '../db/client.ts'
import { proved, tellChange } from '../members/security.tsx'
import { ID, type App, type C, type Web } from '../web/context.tsx'
import { Check, Field, Problem, Time } from '../web/parts.tsx'

const MOST = 20
const START = 'phurmur_'

/** Whose key this is, and whether it may write. */
export async function findKey(db: Db, key: string): Promise<{ id: string; userId: string; canWrite: boolean } | null> {
  if (!key.startsWith(START)) return null
  const [row] = await db<{ id: string; userId: string; canWrite: boolean; recent: boolean }[]>`
    SELECT id, user_id AS "userId", can_write AS "canWrite", coalesce(used_at > now() - interval '5 minutes', false) AS recent FROM api_keys WHERE token_hash = ${hashToken(key)}`
  if (row && !row.recent) await db`UPDATE api_keys SET used_at = now() WHERE id = ${row.id}`
  return row ?? null
}

/** Under Account: the keys other programs use. */
export function keyRoutes(app: App, web: Web) {
  const { forum } = web
  const { sql } = forum

  const keysPage = async (c: C, { problem, made, name = '' }: { problem?: string; made?: string; name?: string } = {}) => {
    const keys = await sql<{ id: string; name: string; canWrite: boolean; createdAt: Date; usedAt: Date | null }[]>`
      SELECT id, name, can_write AS "canWrite", created_at AS "createdAt", used_at AS "usedAt" FROM api_keys WHERE user_id = ${c.var.who.user!.id} ORDER BY id`
    return web.page(c, t('Keys for other programs'), (
      <>
        <nav class="crumbs" aria-label={t('Where you are')}><a href="/account">{t('Account')}</a></nav>
        <h1>{t('Keys for other programs')}</h1>
        <p>{t('A program with a key sees what you see in the forum, except your private messages. With a key that may write, it posts under your name.')} {t('Its address is')} <code>{forum.config.origin}/api/v1</code></p>
        <Problem text={problem} />
        {made && (
          <div class="notice" role="status">
            <p>{t('This is the key. Copy it now, because it isn’t shown again.')}</p>
            <p><code>{made}</code></p>
          </div>
        )}
        {keys.length > 0 && (
          <ul class="list">
            {keys.map((k) => (
              <li>
                <div>{k.name} <span class="tag">{k.canWrite ? t('Reads and writes') : t('Only reads')}</span>
                  <p class="meta">{t('Added')} <Time at={k.createdAt} day /> · {k.usedAt ? <>{t('Last used')} <Time at={k.usedAt} /></> : t('Never used')}</p>
                </div>
                <form method="post" action={`/account/keys/${k.id}/remove`}><button class="link">{t('Remove')}</button></form>
              </li>
            ))}
          </ul>
        )}
        <h2>{t('New key')}</h2>
        <form method="post" class="stack">
          <Field name="name" label={t('What is it for?')} value={name} required maxlength={60} />
          <Check name="write" label={t('It may also write topics and replies')} checked={false} />
          <button>{t('Make a key')}</button>
        </form>
      </>
    ), problem ? 400 : 200)
  }
  app.get('/account/keys', async (c) => {
    const { user, can } = c.var.who
    if (!user) return web.toSignIn(c)
    return can('api.use') ? keysPage(c) : web.notFound(c)
  })
  app.post('/account/keys', async (c) => {
    const { user, can } = c.var.who
    if (!user) return web.toSignIn(c)
    if (!can('api.use')) return web.notFound(c)
    if (!proved(c)) return c.redirect('/account/prove?next=/account/keys', 303)
    const f = await web.form(c)
    const name = f.get('name')
    if (!name || name.length > 60) return keysPage(c, { problem: t('Write what the key is for, in at most 60 characters.'), name })
    const [count] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM api_keys WHERE user_id = ${user.id}`
    if (count!.n >= MOST) return keysPage(c, { problem: t('You have {n} keys already. Remove one first.', { n: MOST }), name })
    const made = START + newToken()
    await sql`INSERT INTO api_keys (user_id, name, token_hash, can_write) VALUES (${user.id}, ${name}, ${hashToken(made)}, ${f.has('write')})`
    await tellChange(forum, user.email, t('The key “{name}” for another program was added to your account.', { name }), '/account/keys')
    return keysPage(c, { made })
  })
  app.post(`/account/keys/:id${ID}/remove`, async (c) => {
    const { user } = c.var.who
    if (!user) return web.toSignIn(c)
    await sql`DELETE FROM api_keys WHERE id = ${c.req.param('id')} AND user_id = ${user.id}`
    return c.redirect('/account/keys', 303)
  })
}
