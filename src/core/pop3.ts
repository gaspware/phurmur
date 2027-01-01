import { connect as plain, type Socket } from 'node:net'
import { connect as secure } from 'node:tls'

// Just enough of POP3 (RFC 1939) to empty a mailbox.

export type Mailbox = { host: string; port: number; user: string; password: string }
const local = (host: string) => ['localhost', '127.0.0.1'].includes(host)

/** Lines from a mail server, one answer at a time. */
function reader(socket: Socket, max: number) {
  let data = Buffer.alloc(0)
  let failed: Error | null = null
  let wake = () => {}
  socket.on('data', (part: Buffer) => {
    data = Buffer.concat([data, part])
    if (data.length > max) socket.destroy(new Error('The message is too large'))
    wake()
  })
  socket.on('error', (err) => {
    failed = err
    wake()
  })
  socket.on('close', () => {
    failed ??= new Error('The mail server ended the connection')
    wake()
  })
  socket.setTimeout(30_000, () => socket.destroy(new Error('The mail server took too long')))
  /** Everything up to and without the ending. */
  return async (ending: string): Promise<Buffer> => {
    for (;;) {
      const at = data.indexOf(ending)
      if (at >= 0) {
        const found = data.subarray(0, at)
        data = data.subarray(at + ending.length)
        return found
      }
      if (failed) throw failed
      await new Promise<void>((resolve) => (wake = resolve))
    }
  }
}

/** Hands over each message in a mailbox, and deletes it when that went well. Those that are too large are deleted unread. */
export async function readMailbox({ host, port, user, password }: Mailbox, each: (raw: Buffer) => Promise<void>, { max = 5_000_000, most = 50, look = false } = {}): Promise<number> {
  // A password never goes unencrypted to another machine.
  const socket = local(host) && port !== 995 ? plain(port, host) : secure({ port, host, servername: host })
  const until = reader(socket, max * 2)
  const line = async () => (await until('\r\n')).toString('latin1')
  const ask = async (command: string, secret = false) => {
    if (/[\r\n]/.test(command)) throw new Error('A name or password can’t have several lines')
    socket.write(`${command}\r\n`)
    const answer = await line()
    if (!answer.startsWith('+OK')) throw new Error(secret ? 'The mail server refused the username or password' : `The mail server said: ${answer.slice(0, 200)}`)
    return answer
  }
  try {
    const greeting = await line()
    if (!greeting.startsWith('+OK')) throw new Error(`The mail server said: ${greeting.slice(0, 200)}`)
    await ask(`USER ${user}`, true)
    await ask(`PASS ${password}`, true)
    const count = Number((await ask('STAT')).split(' ')[1])
    if (!Number.isInteger(count)) throw new Error('The mail server gave an answer that makes no sense')
    const now = look ? 0 : Math.min(count, most)
    for (let n = 1; n <= now; n++) {
      const size = Number((await ask(`LIST ${n}`)).split(' ')[2])
      if (size <= max) {
        await ask(`RETR ${n}`)
        // An empty line before the end is part of the message. Lines that start with a dot have one more.
        const raw = await until('\r\n.\r\n')
        await each(Buffer.from(raw.toString('latin1').replace(/^\.\./gm, '.'), 'latin1'))
      }
      await ask(`DELE ${n}`)
    }
    // Only now are they really deleted.
    await ask('QUIT')
    return now
  } finally {
    socket.destroy()
  }
}

/** Signs in and changes nothing. Throws when that doesn't work. */
export const testMailbox = (box: Mailbox) => readMailbox(box, async () => {}, { look: true })
