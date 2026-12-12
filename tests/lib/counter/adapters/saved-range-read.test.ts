/*
 * The Menu pages' saved-load scheme (`adapters/saved-range-read.ts`).
 *
 * - The key carries the span's version; a generation bump, or a bump of a day
 *   inside the span, loads again; a day outside the span does not.
 * - Open span: 10 minutes. Past span: `CLOSED_RANGE_TTL`.
 * - Not saved without Redis, when the version read fails, or past 400 days.
 * - A tagged range read nested inside (the `getItemDiscounts` shape) is keyed
 *   by its own version too, so a write that bumps the version but busts no tag
 *   (the orders sync) cannot leave the outer save holding the inner's old value.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const redisStore = new Map<string, string>()
const ttls = new Map<string, number>()
const tagSets = new Map<string, Set<string>>()
let redisOn = true
let mgetFails = false
const read = (k: string) => (redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : null)
const incr = (k: string) => {
  const n = Number(read(k) ?? 0) + 1
  redisStore.set(k, JSON.stringify(n))
  return n
}
const fakeRedis = {
  async get(k: string) {
    return read(k)
  },
  async mget(...keys: string[]) {
    if (mgetFails) throw new Error("redis down")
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
          redisStore.set(k, JSON.stringify(v))
          if (opts?.ex) ttls.set(k, opts.ex)
        })
        return p
      },
      incr(k: string) {
        ops.push(() => incr(k))
        return p
      },
      sadd(k: string, m: string) {
        ops.push(() => tagSets.set(k, (tagSets.get(k) ?? new Set()).add(m)))
        return p
      },
      expire() {
        return p
      },
      async exec() {
        ops.forEach((f) => f())
        return []
      },
    }
    return p
  },
}
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => (redisOn ? fakeRedis : null) }))
vi.mock("@/lib/monitoring/cache-stats", () => ({
  bumpHit: () => {},
  bumpMiss: () => {},
  bumpWrite: () => {},
  bumpBust: () => {},
  bumpFailure: () => {},
  prefixOf: (k: string) => k.split(":")[0],
}))
vi.mock("@/lib/monitoring/errors", () => ({ recordError: async () => {} }))

import { cached } from "@/lib/cache/cached"
import { otterRangeTags, rangeTtl } from "@/lib/cache/range"
import { bumpClosedGeneration, bumpDays, CLOSED_RANGE_TTL, inVersionedSave } from "@/lib/cache/closed-range"
import {
  MAX_SAVED_DAYS,
  SAVED_OPEN_TTL,
  savedRangeRead,
  savedSpan,
} from "@/lib/counter/adapters/saved-range-read"

const utc = (y: number, m: number, d: number, h = 0, min = 0, s = 0) => new Date(Date.UTC(y, m, d, h, min, s))
// "Today" is 2026-10-10 in LA throughout.
const NOW = new Date("2026-10-10T19:00:00Z")
const PAST = savedSpan(utc(2026, 9, 1), utc(2026, 9, 3, 23, 59, 59))
const OPEN = savedSpan(utc(2026, 9, 4), utc(2026, 9, 10, 23, 59, 59))
const savedKeys = (name: string) => [...redisStore.keys()].filter((k) => k.startsWith(`counter:${name}:`))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  redisStore.clear()
  ttls.clear()
  tagSets.clear()
  redisOn = true
  mgetFails = false
})
afterEach(() => {
  vi.useRealTimers()
})

describe("savedRangeRead", () => {
  it("keys by name, scope and version; a hit equals the miss and does not load", async () => {
    const load = vi.fn(async () => ({ n: 1, d: null }))
    const miss = await savedRangeRead("t:v1", { a: "acct" }, PAST, load)
    const hit = await savedRangeRead("t:v1", { a: "acct" }, PAST, load)
    expect(load).toHaveBeenCalledTimes(1)
    expect(hit).toEqual(miss)
    const [key] = savedKeys("t:v1")
    // `counter:<name>:<scope>:<generation>.<hash of the days>`
    expect(key).toMatch(/^counter:t:v1:a=acct:0\.[0-9a-z]+$/)
  })

  it("past span: CLOSED_RANGE_TTL. Open span: ten minutes, not rangeTtl's sixty seconds", async () => {
    await savedRangeRead("t:v1", { s: "past" }, PAST, async () => 1)
    await savedRangeRead("t:v1", { s: "open" }, OPEN, async () => 2)
    const [past] = savedKeys("t:v1").filter((k) => k.includes("s=past"))
    const [open] = savedKeys("t:v1").filter((k) => k.includes("s=open"))
    expect(ttls.get(past)).toBe(CLOSED_RANGE_TTL)
    expect(ttls.get(open)).toBe(SAVED_OPEN_TTL)
    expect(SAVED_OPEN_TTL).toBe(600)
    expect(rangeTtl(OPEN.to)).toBe(60)
    expect(tagSets.size).toBe(0)
  })

  it("a generation bump (any app write to a figure model) loads again, open or past", async () => {
    for (const span of [PAST, OPEN]) {
      let n = 0
      const load = vi.fn(async () => ++n)
      expect(await savedRangeRead("t:v1", { a: 1 }, span, load)).toBe(1)
      await bumpClosedGeneration()
      expect(await savedRangeRead("t:v1", { a: 1 }, span, load)).toBe(2)
      expect(await savedRangeRead("t:v1", { a: 1 }, span, load)).toBe(2)
      expect(load).toHaveBeenCalledTimes(2)
    }
  })

  it("a day bump inside the span (a scoped sync's day, today included) loads again; outside does not", async () => {
    let n = 0
    const load = vi.fn(async () => ++n)
    await savedRangeRead("t:v1", {}, OPEN, load)
    await bumpDays(["2026-09-30", "2026-10-11"])
    expect(await savedRangeRead("t:v1", {}, OPEN, load)).toBe(1)
    await bumpDays(["2026-10-10"])
    expect(await savedRangeRead("t:v1", {}, OPEN, load)).toBe(2)
    await bumpDays(["2026-10-04"])
    expect(await savedRangeRead("t:v1", {}, OPEN, load)).toBe(3)
  })

  it("is not saved without Redis, when the version read fails, or past MAX_SAVED_DAYS", async () => {
    const load = vi.fn(async () => 1)
    redisOn = false
    await savedRangeRead("t:v1", {}, PAST, load)
    redisOn = true
    mgetFails = true
    await savedRangeRead("t:v1", {}, PAST, load)
    mgetFails = false
    await savedRangeRead("t:v1", {}, savedSpan(utc(2025, 0, 1), utc(2026, 9, 3)), load)
    expect(MAX_SAVED_DAYS).toBe(400)
    expect(load).toHaveBeenCalledTimes(3)
    expect(savedKeys("t:v1")).toHaveLength(0)
  })

  it("a span covers its comparison windows end to end", () => {
    const s = savedSpan(utc(2026, 9, 8), utc(2026, 9, 10), [
      { startDate: utc(2026, 9, 1), endDate: utc(2026, 9, 7) },
    ])
    expect(s.from).toEqual(utc(2026, 9, 1))
    expect(s.to).toEqual(utc(2026, 9, 10))
  })

  it("runs its loader in a versioned save, and only its loader", async () => {
    expect(inVersionedSave()).toBe(false)
    let inside = false
    await savedRangeRead("t:v1", {}, PAST, async () => (inside = inVersionedSave()))
    expect(inside).toBe(true)
    expect(inVersionedSave()).toBe(false)
  })
})

describe("a tagged range read nested inside a saved load", () => {
  // The `getItemDiscounts` shape: `cached(key, rangeTtl, otterRangeTags, ...)`.
  let discount = 0.1
  const inner = vi.fn(async () => ({ share: discount }))
  const innerRead = (span: { from: Date; to: Date }) =>
    cached("counter:inner", rangeTtl(span.to), otterRangeTags(span.from, span.to), inner)
  const outerRead = (span: { from: Date; to: Date }) =>
    savedRangeRead("outer:v1", {}, span, async () => ({ ...(await innerRead(span)) }))

  beforeEach(() => {
    discount = 0.1
    inner.mockClear()
  })

  it("an open range: a write that bumps the version and busts no tag cannot pin the old inner value", async () => {
    // The page beside it (outside any save) leaves a tagged inner entry.
    expect(await innerRead(OPEN)).toEqual({ share: 0.1 })
    expect(await outerRead(OPEN)).toEqual({ share: 0.1 })

    // The orders sync writes `OtterOrder*` through the Prisma client: a
    // generation bump, and no `otter` bust. The tagged entry outside lives on.
    discount = 0.4
    await bumpClosedGeneration()
    expect(await innerRead(OPEN)).toEqual({ share: 0.1 })

    // The outer misses on the new version, and its inner read is versioned
    // too, so it loads the new share rather than the tagged old one.
    expect(await outerRead(OPEN)).toEqual({ share: 0.4 })
    const outerKey = savedKeys("outer:v1").at(-1)!
    expect(ttls.get(outerKey)).toBe(SAVED_OPEN_TTL)
  })

  it("inside a save the inner key carries its version, keeps its tags and its own TTL", async () => {
    await outerRead(OPEN)
    const innerKeys = [...redisStore.keys()].filter((k) => k.startsWith("counter:inner"))
    expect(innerKeys).toHaveLength(1)
    expect(innerKeys[0]).toMatch(/^counter:inner:ov\d+\.[0-9a-z]+$/)
    expect(ttls.get(innerKeys[0])).toBe(60)
    expect(tagSets.get("tag:otter")?.has(innerKeys[0])).toBe(true)
    expect([...tagSets.keys()].some((t) => t.includes("__"))).toBe(false)
  })

  it("outside a save the inner read is unchanged: tagged, unversioned", async () => {
    await innerRead(OPEN)
    expect([...redisStore.keys()]).toContain("counter:inner")
  })

  it("a past range was already versioned inside and out", async () => {
    await innerRead(PAST)
    await outerRead(PAST)
    const innerKeys = [...redisStore.keys()].filter((k) => k.startsWith("counter:inner"))
    expect(innerKeys).toHaveLength(1)
    expect(innerKeys[0]).toMatch(/:cv/)
  })
})
