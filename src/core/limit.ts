/** One connection usually has a whole /64 of IPv6 addresses, so they count as one. */
export function oneNetwork(address: string): string {
  if (!address.includes(':')) return address
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  if (mapped) return mapped[1]!
  const [start, end] = address.split('%')[0]!.split('::') as [string, string?]
  const parts = start ? start.split(':') : []
  const last = end ? end.split(':') : []
  const all = end === undefined ? parts : [...parts, ...Array<string>(Math.max(0, 8 - parts.length - last.length)).fill('0'), ...last]
  return `${all.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`
}

/** Counts attempts per key in memory. Enough while Phurmur runs as one process. */
export function createLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const seen = new Map<string, { count: number; until: number }>()
  let swept = 0
  return {
    /** Counts one attempt and says whether it is allowed. */
    take(key: string): boolean {
      const at = now()
      if (seen.size > 10_000 && at > swept + 10_000) {
        swept = at
        for (const [k, v] of seen) if (v.until <= at) seen.delete(k)
      }
      const entry = seen.get(key)
      if (!entry || entry.until <= at) {
        seen.set(key, { count: 1, until: at + windowMs })
        return true
      }
      return ++entry.count <= max
    },
    clear: (key: string) => void seen.delete(key),
  }
}
