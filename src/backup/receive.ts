import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { t } from '../core/i18n.ts'
import { saveFile } from './tar.ts'

/**
 * Takes a form with text fields and then one file, and writes the file to disk as it arrives. A backup can be
 * far larger than the memory, which the ordinary way of reading forms would need. check sees the text fields
 * first and can refuse the file.
 */
export async function receiveFile(request: Request, folder: string, check: (fields: Record<string, string>) => string | undefined): Promise<{ problem: string } | { file: string }> {
  const boundary = /^multipart\/form-data;.*boundary="?([^";]{1,100})"?/i.exec(request.headers.get('content-type') ?? '')?.[1]
  if (!boundary || !request.body) return { problem: t('Choose a file first.') }
  const input = request.body[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>
  const fields: Record<string, string> = {}
  const end = Buffer.from(`\r\n--${boundary}`)
  // As if a line ended before the first boundary, so all of them look the same.
  let held = Buffer.from('\r\n')
  const more = async () => {
    const { done, value } = await input.next()
    if (done) throw new Error('The form was cut off')
    held = Buffer.concat([held, value])
  }
  /** Everything before a marker, which is taken too. */
  const until = async (marker: Buffer | string, max: number) => {
    let at: number
    while ((at = held.indexOf(marker)) < 0) {
      if (held.length > max) throw new Error('The form is not valid')
      await more()
    }
    const part = held.subarray(0, at)
    held = held.subarray(at + marker.length)
    return part
  }
  await until(end, 1000)
  for (;;) {
    while (held.length < 2) await more()
    if (held.subarray(0, 2).toString() === '--') return { problem: t('Choose a file first.') }
    const head = (await until('\r\n\r\n', 10_000)).toString()
    const name = /; name="([^"]*)"/i.exec(head)?.[1] ?? ''
    if (!/; filename="/i.test(head)) {
      if (Object.keys(fields).length > 10) throw new Error('The form is not valid')
      fields[name] = (await until(end, 10_000)).toString().trim()
      continue
    }
    const problem = check(fields)
    if (problem) return { problem }
    async function* body() {
      for (;;) {
        const at = held.indexOf(end)
        if (at >= 0) {
          yield held.subarray(0, at)
          held = held.subarray(at + end.length)
          return
        }
        // The last bytes may be the start of the boundary.
        const safe = held.length - end.length
        if (safe > 0) {
          yield held.subarray(0, safe)
          held = held.subarray(safe)
        }
        await more()
      }
    }
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const id = randomBytes(4).toString('hex')
    const unfinished = join(folder, `.receiving-${id}`)
    try {
      await saveFile(unfinished, body())
      const file = `uploaded-${id}.tar.gz`
      await rename(unfinished, join(folder, file))
      return { file }
    } catch (err) {
      await rm(unfinished, { force: true })
      throw err
    }
  }
}
