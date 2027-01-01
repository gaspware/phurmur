import { lookup } from 'node:dns/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { version } from '../web/version.ts'

// Members decide what is fetched here, so it must never reach the server itself or the network it is in.

const closed = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) closed.addSubnet(net, bits)
const open6 = new BlockList()
open6.addSubnet('2000::', 3, 'ipv6')
const closed6 = new BlockList()
// Documentation, and addresses that carry an IPv4 address inside them.
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) closed6.addSubnet(net, bits, 'ipv6')

/** Whether an address is on the open internet. */
export const isPublic = (ip: string) => (isIP(ip) === 4 ? !closed.check(ip) : isIP(ip) === 6 && open6.check(ip, 'ipv6') && !closed6.check(ip, 'ipv6'))

export type Fetched = { url: string; type: string; data: Buffer }
type Options = { max: number; accept: string; cut?: boolean; allow?: (ip: string) => boolean; signal?: AbortSignal }

/** Reads a page or picture from the open internet. With cut, a longer one is read up to max instead of refused. */
export async function fetchPublic(address: string, options: Options): Promise<Fetched> {
  const signal = options.signal ?? AbortSignal.timeout(10_000)
  let url = new URL(address)
  for (let hop = 0; hop < 4; hop++) {
    const res = await open(url, { ...options, signal })
    const { statusCode = 0, headers } = res
    if (statusCode >= 300 && statusCode < 400 && headers.location && URL.canParse(headers.location, url)) {
      res.destroy()
      url = new URL(headers.location, url)
      continue
    }
    if (statusCode !== 200) {
      res.destroy()
      throw new Error(`answered ${statusCode}`)
    }
    return { url: url.href, type: String(headers['content-type'] ?? '').toLowerCase(), data: await read(res, options) }
  }
  throw new Error('too many redirects')
}

async function open(url: URL, { accept, allow = isPublic, signal }: Options): Promise<IncomingMessage> {
  if (!/^https?:$/.test(url.protocol) || url.username || (url.port && allow === isPublic)) throw new Error('not an ordinary web address')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  // Looked up once and then connected to, so a name can't point somewhere else a moment later.
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  const good = found.filter((x) => allow(x.address))
  if (!good.length || good.length < found.length) throw new Error('not on the open internet')
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      signal, agent: false,
      headers: { accept, 'accept-encoding': 'identity', 'accept-language': 'en', 'user-agent': `Mozilla/5.0 (compatible; Phurmur/${version}; link preview)` },
      lookup: (_host, opts, done) => (opts.all ? (done as any)(null, good) : (done as any)(null, good[0]!.address, good[0]!.family)),
    }, resolve)
    req.on('error', reject)
    req.end()
  })
}

async function read(res: IncomingMessage, { max, cut }: Options): Promise<Buffer> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of res as AsyncIterable<Buffer>) {
    parts.push(part)
    size += part.length
    if (size <= max) continue
    if (!cut) throw new Error('too large')
    break
  }
  return Buffer.concat(parts).subarray(0, max)
}
