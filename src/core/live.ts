type Listener = { userId: string | null; topicId: string | null; wake: (end?: boolean) => void }
/** More open pages than this get their news when they are loaded again. */
const MOST = 5000
const PER_PERSON = 20

/** Tells open pages that something changed. They then look for themselves what they may see. */
export class Live {
  #open = new Map<Listener, string>()

  /** Null when there are too many already. Who is the member or the address they are counted for. */
  join(who: string, listener: Listener): (() => void) | null {
    let same = 0
    for (const other of this.#open.values()) if (other === who) same++
    if (this.#open.size >= MOST || same >= PER_PERSON) return null
    this.#open.set(listener, who)
    return () => void this.#open.delete(listener)
  }

  topic(id: string) {
    for (const x of this.#open.keys()) if (x.topicId === id) x.wake()
  }
  members(ids: Iterable<string>) {
    const all = new Set(ids)
    for (const x of this.#open.keys()) if (x.userId && all.has(x.userId)) x.wake()
  }
  /** Ends all of them, because a server doesn't stop while pages are connected. */
  close() {
    for (const x of this.#open.keys()) x.wake(true)
  }
}
