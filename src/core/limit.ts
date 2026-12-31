/** Counts attempts per key in memory. Enough while Phurmur runs as one process. */
export function createLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const seen = new Map<string, { count: number; until: number }>()
  return {
    /** Counts one attempt and says whether it is allowed. */
    take(key: string): boolean {
      const at = now()
      if (seen.size > 10_000) for (const [k, v] of seen) if (v.until <= at) seen.delete(k)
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
