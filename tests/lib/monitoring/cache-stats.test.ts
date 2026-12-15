// Cache hit/miss counters: flushed after the response (never inside the
// render), in one statement, with the same totals as one upsert per prefix,
// none lost and none counted twice, including when two flushes overlap or one
// fails. And the write must move no saved-figure version.

import { describe, it, expect, vi, beforeEach } from "vitest"

type Row = { hits: number; misses: number; writes: number; busts: number; failures: number }

// In-memory CacheStat with the statement's semantics: per row, insert or add.
const table = new Map<string, Row>()
const statements: Array<{ sql: string; values: unknown[] }> = []
let failNext = 0
let holdNext: Promise<void> | null = null

function applyInsert(values: unknown[]) {
  for (let i = 0; i < values.length; i += 8) {
    const [, hour, prefix, hits, misses, writes, busts, failures] = values.slice(i, i + 8) as [
      string, Date, string, number, number, number, number, number,
    ]
    const key = `${hour.toISOString()}|${prefix}`
    const cur = table.get(key) ?? { hits: 0, misses: 0, writes: 0, busts: 0, failures: 0 }
    table.set(key, {
      hits: cur.hits + hits,
      misses: cur.misses + misses,
      writes: cur.writes + writes,
      busts: cur.busts + busts,
      failures: cur.failures + failures,
    })
  }
}

const queryRaw = vi.fn(async (q: { sql: string; values: unknown[] }) => {
  statements.push({ sql: q.sql, values: q.values })
  if (holdNext) {
    const h = holdNext
    holdNext = null
    await h
  }
  if (failNext > 0) {
    failNext--
    throw new Error("db blip")
  }
  applyInsert(q.values)
  return []
})
const upsert = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: (q: never) => queryRaw(q), cacheStat: { upsert: (...a: never[]) => upsert(...a) } },
}))

// `after`: either queue the callback (inside a request) or throw as Next does
// outside one.
const afterQueue: Array<() => unknown> = []
let inRequest = true
vi.mock("next/server", () => ({
  after: (task: () => unknown) => {
    if (!inRequest) throw new Error("`after` was called outside a request scope.")
    afterQueue.push(task)
  },
}))

async function load() {
  vi.resetModules()
  return import("@/lib/monitoring/cache-stats")
}

async function drainAfter() {
  while (afterQueue.length) await afterQueue.shift()!()
}

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0))

function totals(): Record<string, Row> {
  const out: Record<string, Row> = {}
  for (const [k, v] of table) out[k.split("|")[1]] = v
  return out
}

/** What one `upsert … increment` per prefix per flush would have stored. */
function expectedFor(ops: Array<[keyof Row, string]>): Record<string, Row> {
  const out: Record<string, Row> = {}
  for (const [field, prefix] of ops) {
    out[prefix] ??= { hits: 0, misses: 0, writes: 0, busts: 0, failures: 0 }
    out[prefix][field]++
  }
  return out
}

const BUMP = { hits: "bumpHit", misses: "bumpMiss", writes: "bumpWrite", busts: "bumpBust", failures: "bumpFailure" } as const

function sequence(n: number): Array<[keyof Row, string]> {
  const fields: Array<keyof Row> = ["hits", "misses", "writes", "busts", "failures"]
  const prefixes = ["pnl", "counter", "menu", "labor"]
  return Array.from({ length: n }, (_, i) => [fields[(i * 7) % 5], prefixes[(i * 3) % 4]])
}

beforeEach(() => {
  table.clear()
  statements.length = 0
  afterQueue.length = 0
  failNext = 0
  holdNext = null
  inRequest = true
  queryRaw.mockClear()
  upsert.mockClear()
})

describe("cache-stats flush", () => {
  it("does not write during the render: the flush waits for after()", async () => {
    const m = await load()
    for (let i = 0; i < 25; i++) m.bumpHit("pnl")
    await flushMicrotasks()
    expect(queryRaw).not.toHaveBeenCalled()
    expect(afterQueue).toHaveLength(1)
    await drainAfter()
    expect(queryRaw).toHaveBeenCalledTimes(1)
    expect(totals()).toEqual({ pnl: { hits: 25, misses: 0, writes: 0, busts: 0, failures: 0 } })
  })

  it("writes every prefix in ONE statement, never per-prefix upserts", async () => {
    const m = await load()
    m.bumpHit("a")
    m.bumpMiss("b")
    m.bumpWrite("c")
    const r = await m.flushCacheStats()
    expect(r).toEqual({ flushed: 3 })
    expect(queryRaw).toHaveBeenCalledTimes(1)
    expect(upsert).not.toHaveBeenCalled()
    expect(statements[0].sql).toMatch(/INSERT INTO "CacheStat"/)
    expect(statements[0].sql).toMatch(/ON CONFLICT \("hourBucket", "keyPrefix"\) DO UPDATE/)
    expect(statements[0].sql).toMatch(/"hits"\s*=\s*"CacheStat"\."hits"\s*\+\s*EXCLUDED\."hits"/)
  })

  it("same totals as one upsert per prefix for the same sequence of operations", async () => {
    const m = await load()
    const ops = sequence(203)
    for (const [field, prefix] of ops) m[BUMP[field]](prefix)
    await drainAfter()
    await m.flushCacheStats() // the tail below 25
    expect(totals()).toEqual(expectedFor(ops))
  })

  it("outside a request scope it flushes fire-and-forget, with no unhandled rejection", async () => {
    inRequest = false
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      const m = await load()
      failNext = 1
      for (let i = 0; i < 25; i++) m.bumpMiss("cron")
      await flushMicrotasks()
      expect(queryRaw).toHaveBeenCalledTimes(1) // ran without after(), and failed
      expect(totals()).toEqual({})
      for (let i = 0; i < 25; i++) m.bumpMiss("cron")
      await flushMicrotasks()
      expect(totals()).toEqual({ cron: { hits: 0, misses: 50, writes: 0, busts: 0, failures: 0 } })
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off("unhandledRejection", unhandled)
    }
  })

  it("two overlapping flushes neither lose nor double-count", async () => {
    const m = await load()
    m.bumpHit("pnl")
    m.bumpHit("menu")
    let release!: () => void
    holdNext = new Promise<void>((r) => (release = r))
    const first = m.flushCacheStats() // snapshot taken, statement in flight
    m.bumpHit("pnl")
    m.bumpBust("menu")
    const second = m.flushCacheStats()
    await second
    release()
    await first
    await m.flushCacheStats() // nothing left
    expect(queryRaw).toHaveBeenCalledTimes(2)
    expect(totals()).toEqual({
      pnl: { hits: 2, misses: 0, writes: 0, busts: 0, failures: 0 },
      menu: { hits: 1, misses: 0, writes: 0, busts: 1, failures: 0 },
    })
  })

  it("a failed statement restores every count once; the retry writes it once", async () => {
    const m = await load()
    m.bumpHit("a")
    m.bumpFailure("b")
    failNext = 1
    expect(await m.flushCacheStats()).toEqual({ flushed: 0 })
    m.bumpHit("a")
    expect(await m.flushCacheStats()).toEqual({ flushed: 2 })
    expect(totals()).toEqual({
      a: { hits: 2, misses: 0, writes: 0, busts: 0, failures: 0 },
      b: { hits: 0, misses: 0, writes: 0, busts: 0, failures: 1 },
    })
  })

  it("an empty map runs no statement", async () => {
    const m = await load()
    expect(await m.flushCacheStats()).toEqual({ flushed: 0 })
    expect(queryRaw).not.toHaveBeenCalled()
  })
})

describe("CacheStat moves no saved version", () => {
  it("the operation used ($queryRaw) is not a write to the Prisma hook, and CacheStat is in no model set", async () => {
    vi.doUnmock("@/lib/prisma")
    const cr = await vi.importActual<typeof import("@/lib/cache/closed-range")>("@/lib/cache/closed-range")
    expect(cr.isFigureWrite(undefined, "$queryRaw")).toBe(false)
    expect(cr.isInventoryWrite(undefined, "$queryRaw")).toBe(false)
    expect(cr.isDecisionsWrite(undefined, "$queryRaw")).toBe(false)
    expect(cr.isFigureWrite("CacheStat", "upsert")).toBe(false)
    // The trap this avoids: a raw *execute* counts as a figure write.
    expect(cr.isFigureWrite(undefined, "$executeRaw")).toBe(true)
  })
})
