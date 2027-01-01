import { keepMessageUploads } from '../core/uploads.ts'
import type { Db, Sql } from '../db/client.ts'
import { PAGE_SIZE } from '../forum/queries.ts'
import { notIgnored } from '../members/ignores.ts'

export type Person = { id: string; username: string; avatar: string | null }
export type Conversation = { id: string; title: string; others: Person[]; lastAt: Date; lastNumber: number; readNumber: number }
export type Message = { id: string; number: number; authorId: string | null; author: string | null; avatar: string | null; body: string; createdAt: Date }

const columns = (db: Db, userId: string) => db`c.id, c.title, c.last_message_at AS "lastAt", c.last_number AS "lastNumber", m.read_number AS "readNumber",
  (SELECT coalesce(json_agg(json_build_object('id', u.id::text, 'username', u.username, 'avatar', '/uploads/' || u.avatar) ORDER BY lower(u.username)), '[]')
    FROM conversation_members o JOIN users u ON u.id = o.user_id WHERE o.conversation_id = c.id AND o.user_id <> ${userId}) AS others`
/** Whether something is new in conversation c for its member m. What an ignored member wrote doesn't count. */
const isNew = (db: Db, userId: string) => db`EXISTS (SELECT 1 FROM messages p WHERE p.conversation_id = c.id AND p.number > m.read_number
  AND p.author_id IS DISTINCT FROM ${userId} AND ${notIgnored(db, 'p', userId)})`
const mine = (db: Db, userId: string) => db`conversation_members m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = ${userId}`

/** One page of someone's conversations, the latest first. */
export async function listConversations(db: Db, userId: string, page: number) {
  const [count] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM ${mine(db, userId)}`
  const list = await db<(Conversation & { isNew: boolean })[]>`SELECT ${columns(db, userId)}, ${isNew(db, userId)} AS "isNew" FROM ${mine(db, userId)}
    ORDER BY c.last_message_at DESC, c.id DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`
  return { list, total: count!.n }
}
export const countNew = async (db: Db, userId: string) =>
  (await db<{ n: number }[]>`SELECT count(*)::int AS n FROM ${mine(db, userId)} AND ${isNew(db, userId)}`)[0]!.n
/** Null for everyone who isn't in the conversation, whoever they are. */
export const findConversation = async (db: Db, id: string, userId: string) =>
  (await db<Conversation[]>`SELECT ${columns(db, userId)} FROM ${mine(db, userId)} AND c.id = ${id}`)[0] ?? null

const messageColumns = (db: Db) => db`p.id, p.number, p.author_id AS "authorId", u.username AS author, '/uploads/' || u.avatar AS avatar, p.body, p.created_at AS "createdAt"`
/** The last messages, or those before a number. */
export const listMessages = async (db: Db, conversationId: string, before: number | null, limit: number) => (await db<Message[]>`
  SELECT ${messageColumns(db)} FROM messages p LEFT JOIN users u ON u.id = p.author_id
  WHERE p.conversation_id = ${conversationId} ${before ? db`AND p.number < ${before}` : db``} ORDER BY p.number DESC LIMIT ${limit}`).reverse()
/** A message in a conversation this member is in. */
export const findMessage = async (db: Db, id: string, userId: string) => (await db<(Message & { conversationId: string })[]>`
  SELECT ${messageColumns(db)}, p.conversation_id AS "conversationId" FROM messages p LEFT JOIN users u ON u.id = p.author_id
  WHERE p.id = ${id} AND EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = p.conversation_id AND user_id = ${userId})`)[0] ?? null

export async function markSeen(db: Db, conversationId: string, userId: string, upTo: number) {
  await db`UPDATE conversation_members SET read_number = greatest(read_number, ${upTo}), mailed_at = NULL
    WHERE conversation_id = ${conversationId} AND user_id = ${userId} AND (read_number < ${upTo} OR mailed_at IS NOT NULL)`
}

async function add(db: Db, conversationId: string, authorId: string, body: string): Promise<number | null> {
  const [row] = await db<{ number: number }[]>`UPDATE conversations SET last_number = last_number + 1, last_message_at = now() WHERE id = ${conversationId} RETURNING last_number AS number`
  if (!row) return null
  const [message] = await db<{ id: string }[]>`INSERT INTO messages (conversation_id, number, author_id, body) VALUES (${conversationId}, ${row.number}, ${authorId}, ${body}) RETURNING id`
  await keepMessageUploads(db, message!.id, body)
  await markSeen(db, conversationId, authorId, row.number)
  return row.number
}
export const send = (sql: Sql, conversationId: string, authorId: string, body: string) => sql.begin((tx) => add(tx, conversationId, authorId, body))
export const start = (sql: Sql, { authorId, to, title, body }: { authorId: string; to: string[]; title: string; body: string }) => sql.begin(async (tx) => {
  const [row] = await tx<{ id: string }[]>`INSERT INTO conversations (title) VALUES (${title}) RETURNING id`
  await tx`INSERT INTO conversation_members (conversation_id, user_id) SELECT ${row!.id}, id FROM users WHERE id = ANY (${[authorId, ...to]}::bigint[])`
  await add(tx, row!.id, authorId, body)
  return row!.id
})

const dropEmpty = (db: Db) => db`DELETE FROM conversations c WHERE NOT EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id)`
/** When the last one leaves, the conversation is gone. */
export const leave = (sql: Sql, conversationId: string, userId: string) => sql.begin(async (tx) => {
  await tx`SELECT 1 FROM conversations WHERE id = ${conversationId} FOR UPDATE`
  await tx`DELETE FROM conversation_members WHERE conversation_id = ${conversationId} AND user_id = ${userId}`
  await tx`${dropEmpty(tx)} AND c.id = ${conversationId}`
})
/** Conversations that everyone left, such as by deleting their account. */
export const cleanConversations = (db: Db) => dropEmpty(db)

/** Everyone else in a conversation who doesn't ignore the one who wrote, and whether a browser of theirs gets notifications. */
export const othersIn = (db: Db, conversationId: string, authorId: string) => db<{ userId: string; pushes: boolean }[]>`
  SELECT user_id AS "userId", EXISTS (SELECT 1 FROM push_devices WHERE user_id = m.user_id) AS pushes FROM conversation_members m
  WHERE conversation_id = ${conversationId} AND user_id <> ${authorId} AND NOT EXISTS (SELECT 1 FROM ignores WHERE user_id = m.user_id AND ignored_id = ${authorId})`

/** Who has to be told by email, once until they have been there again. */
export const toMail = (db: Db, conversationId: string, authorId: string) => db<{ userId: string }[]>`
  UPDATE conversation_members m SET mailed_at = now() FROM users u
  WHERE m.conversation_id = ${conversationId} AND u.id = m.user_id AND m.user_id <> ${authorId} AND m.mailed_at IS NULL AND u.email_about <> 'none'
    AND NOT EXISTS (SELECT 1 FROM ignores WHERE user_id = m.user_id AND ignored_id = ${authorId})
  RETURNING m.user_id AS "userId"`

// Who can write to whom

export type Recipient = Person & { refuses: boolean }
/** Members by name, and whether they don't want messages from this one. */
export const findRecipients = (db: Db, names: string[], senderId: string) => db<Recipient[]>`
  SELECT id, username, '/uploads/' || avatar AS avatar,
    (messages_from = 'staff' OR EXISTS (SELECT 1 FROM ignores WHERE user_id = u.id AND ignored_id = ${senderId})) AS refuses
  FROM users u WHERE lower(username) = ANY (${names.map((x) => x.toLowerCase())}) AND email_confirmed_at IS NOT NULL ORDER BY lower(username)`
export const startedToday = async (db: Db, userId: string) => (await db<{ n: number }[]>`
  SELECT count(*)::int AS n FROM messages WHERE author_id = ${userId} AND number = 1 AND created_at > now() - interval '1 day'`)[0]!.n
export const shownPosts = async (db: Db, userId: string) => (await db<{ n: number }[]>`
  SELECT count(*)::int AS n FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.author_id = ${userId} AND p.state = 'shown' AND t.state = 'shown'`)[0]!.n

// Reports. A moderator sees the message that was reported, and nothing else of the conversation.

export const addReport = (db: Db, messageId: string, reporterId: string, reason: string) => db`
  INSERT INTO message_reports (message_id, reporter_id, reason) VALUES (${messageId}, ${reporterId}, ${reason}) ON CONFLICT DO NOTHING`
export const countReported = async (db: Db) => (await db<{ n: number }[]>`SELECT count(DISTINCT message_id)::int AS n FROM message_reports WHERE handled_at IS NULL`)[0]!.n
export const listReported = (db: Db) => db<(Message & { reports: { reporter: string | null; reason: string }[] })[]>`
  SELECT ${messageColumns(db)}, (SELECT json_agg(json_build_object('reporter', ru.username, 'reason', r.reason) ORDER BY r.id)
    FROM message_reports r LEFT JOIN users ru ON ru.id = r.reporter_id WHERE r.message_id = p.id AND r.handled_at IS NULL) AS reports
  FROM messages p LEFT JOIN users u ON u.id = p.author_id
  WHERE EXISTS (SELECT 1 FROM message_reports r WHERE r.message_id = p.id AND r.handled_at IS NULL) ORDER BY p.id LIMIT 50`
export const closeReport = (db: Db, messageId: string) => db<{ id: string | null; username: string | null }[]>`
  WITH closed AS (UPDATE message_reports SET handled_at = now() WHERE message_id = ${messageId} AND handled_at IS NULL RETURNING message_id)
  SELECT DISTINCT u.id, u.username FROM closed JOIN messages m ON m.id = closed.message_id LEFT JOIN users u ON u.id = m.author_id`
