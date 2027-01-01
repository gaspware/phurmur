import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'

// Just enough of the tar format for backups, so any other tool can open them too.

const BLOCK = 512

function header(name: string, size: number): Buffer {
  let prefix = ''
  let short = name
  while (Buffer.byteLength(short) > 100) {
    const at = short.indexOf('/')
    if (at < 0) throw new Error(`The name is too long for a backup: ${name}`)
    prefix += (prefix && '/') + short.slice(0, at)
    short = short.slice(at + 1)
  }
  if (Buffer.byteLength(prefix) > 155) throw new Error(`The name is too long for a backup: ${name}`)
  const h = Buffer.alloc(BLOCK)
  const octal = (value: number, at: number, length: number) => h.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at)
  h.write(short, 0)
  octal(0o600, 100, 8)
  octal(0, 108, 8)
  octal(0, 116, 8)
  octal(size, 124, 12)
  octal(Math.floor(Date.now() / 1000), 136, 12)
  h.write('        ', 148)
  h.write('0', 156)
  h.write('ustar\0' + '00', 257)
  h.write(prefix, 345)
  h.write(`${h.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148)
  return h
}
const padding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK)

/** What goes into a tar file: text, or the path of a file. */
export type Entry = { name: string; text: string } | { name: string; path: string }

export async function* writeTar(entries: AsyncIterable<Entry>): AsyncGenerator<Buffer> {
  for await (const entry of entries) {
    if ('text' in entry) {
      const data = Buffer.from(entry.text)
      yield header(entry.name, data.length)
      yield data
      yield padding(data.length)
      continue
    }
    const { size } = await stat(entry.path)
    yield header(entry.name, size)
    // Never more than the header says, also when the file grows meanwhile.
    let left = size
    if (size) for await (const part of createReadStream(entry.path, { end: size - 1 })) {
      left -= part.length
      yield part
    }
    if (left) throw new Error(`${entry.name} changed while it was being backed up`)
    yield padding(size)
  }
  yield Buffer.alloc(BLOCK * 2)
}

/** Calls each for every file. What it doesn't take from body is skipped. */
export async function readTar(source: AsyncIterable<Buffer>, each: (name: string, size: number, body: AsyncIterable<Buffer>) => Promise<void>) {
  const input = source[Symbol.asyncIterator]()
  let held: Buffer = Buffer.alloc(0)
  const more = async () => {
    const { done, value } = await input.next()
    if (done) throw new Error('The backup is not complete')
    held = held.length ? Buffer.concat([held, value]) : value
  }
  const take = async (n: number) => {
    while (held.length < n) await more()
    const part = held.subarray(0, n)
    held = held.subarray(n)
    return part
  }
  for (;;) {
    const h = await take(BLOCK)
    // To the end, so a damaged file is noticed there as well.
    if (h.every((byte) => byte === 0)) {
      while (!(await input.next()).done);
      return
    }
    const text = (at: number, length: number) => h.toString('utf8', at, at + length).split('\0')[0]!
    const sum = h.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0)
    const size = parseInt(text(124, 12), 8)
    if (text(257, 5) !== 'ustar' || parseInt(text(148, 8), 8) !== sum || !(size >= 0)) throw new Error('That is not a backup of Phurmur')
    const name = [text(345, 155), text(0, 100)].filter(Boolean).join('/')
    let left = size
    async function* body() {
      while (left > 0) {
        if (!held.length) await more()
        const part = await take(Math.min(held.length, left))
        left -= part.length
        yield part
      }
    }
    await each(name, size, body())
    for await (const _ of body());
    await take(padding(size).length)
  }
}

/** Writes and waits until it is really on the disk. */
export async function saveFile(path: string, source: AsyncIterable<Buffer | Uint8Array>, mode = 0o600) {
  const file = await open(path, 'wx', mode)
  try {
    for await (const part of source) await file.writeFile(part)
    await file.sync()
  } finally {
    await file.close()
  }
}
