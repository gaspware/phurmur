/** Counts attempts per key in memory. Enough while Phurmur runs as one process. */
export function createLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const seen = new Map<string, { count: number; until: number }>()
  return {
    /** Counts one attempt and says whether it is allowed. */
    take(key: string): boolean {
      const t = now()
      if (seen.size > 10_000) for (const [k, v] of seen) if (v.until <= t) seen.delete(k)
      const entry = seen.get(key)
      if (!entry || entry.until <= t) {
        seen.set(key, { count: 1, until: t + windowMs })
        return true
      }
      entry.count++
      return entry.count <= max
    },
    clear: (key: string) => void seen.delete(key),
  }
}
export type Limiter = ReturnType<typeof createLimiter>
