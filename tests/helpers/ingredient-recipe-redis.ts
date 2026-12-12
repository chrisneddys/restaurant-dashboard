/**
 * Upstash's REST client as the saved reads use it: stores JSON, hands back
 * parsed JSON. Shared by the ingredient, ingredients and recipe saved-read
 * tests (the same fake `menu-item-reads.test.ts` keeps inline).
 */
export function jsonRedis() {
  const store = new Map<string, string>()
  const ttls = new Map<string, number>()
  const read = (k: string) => {
    const v = store.get(k)
    return v === undefined ? null : JSON.parse(v)
  }
  const incr = (k: string) => {
    const n = Number(read(k) ?? 0) + 1
    store.set(k, JSON.stringify(n))
    return n
  }
  const client = {
    store,
    ttls,
    /** Saved folds only, not the version counters beside them. */
    saved: () => [...store.keys()].filter((k) => k.startsWith("counter:")),
    async get(k: string) {
      return read(k)
    },
    async mget(...keys: string[]) {
      return keys.map(read)
    },
    async incr(k: string) {
      return incr(k)
    },
    pipeline() {
      const ops: Array<() => void> = []
      const p = {
        set(k: string, v: unknown, opts?: { ex?: number }) {
          ops.push(() => {
            store.set(k, JSON.stringify(v))
            if (opts?.ex) ttls.set(k, opts.ex)
          })
          return p
        },
        incr(k: string) {
          ops.push(() => incr(k))
          return p
        },
        sadd() {
          return p
        },
        expire() {
          return p
        },
        async exec() {
          ops.forEach((op) => op())
          return []
        },
      }
      return p
    },
  }
  return client
}
