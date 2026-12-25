// batchCanonicalCosts, flattened and saved.
//
// 1. Same answer. The old five-step chain was run against the fixture in
//    `canonical-cost-fixture.ts` BEFORE the change, and its output is kept in
//    `canonical-cost-old-chain.snapshot.json`. The flattened reads must give
//    the identical Map: same keys in the same order, same fields in the same
//    order, same values, same Dates, same absent optional fields.
// 2. Two rounds, not five, and every read bounded by the account.
// 3. Saved: a hit equals the miss and runs no query; a generation bump (what
//    the Prisma hook does after a write) loads again; a failed generation
//    read saves nothing.
// 4. Row order is not load-bearing. Every choice between rows (which SKU
//    match converts, which of two colliding aliases, which of several lines
//    dated the same day) follows a stated order, so the fake database can
//    return its rows in any order and the answer stays the snapshot's. The
//    fixture's tie rows sit where the old chain's heap order happened to agree
//    with that order, which is why the snapshot still holds.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { readFileSync } from "node:fs"
import path from "node:path"
import { buildFixture, makeFakePrisma, describeCostMap, type FakeDb } from "./canonical-cost-fixture"

let db: FakeDb = buildFixture()
let fake = makeFakePrisma(db)
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.prisma
  },
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

/** Upstash's client JSON-encodes on SET and decodes on GET; so does this. */
const store = new Map<string, string>()
let redisOn = false
let failGet = false
const fakeRedis = {
  async get(k: string) {
    if (failGet && k === "cache:closed-gen") throw new Error("redis down")
    return store.has(k) ? JSON.parse(store.get(k)!) : null
  },
  async incr(k: string) {
    const n = Number(store.has(k) ? JSON.parse(store.get(k)!) : 0) + 1
    store.set(k, JSON.stringify(n))
    return n
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown) {
        ops.push(() => store.set(k, JSON.stringify(v)))
        return p
      },
      sadd() {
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

import { vendorMatchKey } from "@/lib/vendor-normalize"
import {
  batchCanonicalCosts,
  loadCanonicalCosts,
  reviveCanonicalCosts,
  SAVED_COSTS_NAME,
  type SavedCanonicalCosts,
} from "@/lib/canonical-cost-batch"
import {
  ALIAS_ORDER,
  INVOICE_LINE_ORDER,
  newestAliasByStoreAndName,
  SKU_MATCH_ORDER,
} from "@/lib/canonical-ingredients"
import { bumpClosedGeneration } from "@/lib/cache/closed-range"
import { buildIdentity, savedAccountKey } from "@/lib/cache/saved-account-read"

const NOW = new Date("2026-12-11T18:30:00.000Z")
const OLD = JSON.parse(
  readFileSync(path.join(__dirname, "canonical-cost-old-chain.snapshot.json"), "utf8"),
) as Record<string, { costs: unknown[]; rounds: number; queries: { name: string; round: number }[] }>

beforeEach(() => {
  db = buildFixture()
  fake = makeFakePrisma(db)
  store.clear()
  redisOn = false
  failGet = false
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe("the flattened reads give the old chain's answer", () => {
  for (const acct of ["acct_a", "acct_b", "acct_none"]) {
    it(`${acct}: identical Map to the snapshot of the old chain`, async () => {
      const { value } = await fake.pump(() => batchCanonicalCosts(acct))
      expect(describeCostMap(value)).toEqual(OLD[acct].costs)
    })
  }

  it("the snapshot exercises every path it claims to", () => {
    const sources = Object.fromEntries(
      (OLD.acct_a.costs as [string, [string, unknown][]][]).map(([id, f]) => {
        const m = Object.fromEntries(f)
        return [id, `${m.source}:${m.sourceLineItemId}`]
      }),
    )
    expect(sources).toEqual({
      ci_manual_prov: "manual:l_mp_new", // manual cost, provenance from its line
      ci_manual_now: "invoice:null", // manual cost, asOfDate = now
      ci_manual_updated: "manual:null", // manual cost, asOfDate = costUpdatedAt
      ci_beef: "invoice:l_beef_2", // spike guard
      ci_steady: "invoice:l_steady_2",
      ci_sauce: "invoice:l_sauce_2", // sku match conversion
      ci_raw: "invoice:l_raw_1",
      ci_approved: "invoice:l_appr",
      ci_yield: "invoice:l_yield",
      ci_unpriced_alias: "invoice:c_rom_ok", // FK lines unpriceable -> alias
      ci_alias_only: "invoice:c_cil", // alias with a factor
      // ci_alias_zero, ci_alias_nocand, ci_missing: no cost at all.
    })
    expect(OLD.acct_b.costs.map((e) => (e as [string])[0])).toEqual(["ci_b_onion"])
  })

  it("the most recently confirmed SKU match wins", async () => {
    const first = (await fake.pump(() => batchCanonicalCosts("acct_a"))).value.get("ci_sauce")
    expect(first?.unitCost).toBe(1.6) // 6.40/lb at 4 each per lb: m_sauce_1, confirmed last
    // Confirm the other one later and it takes over.
    db.skuMatches.find((m) => m.id === "m_sauce_2")!.confirmedAt = new Date("2026-09-01T00:00:00.000Z")
    const after = (await fake.pump(() => batchCanonicalCosts("acct_a"))).value.get("ci_sauce")
    expect(after?.unitCost).toBeCloseTo(1.28) // 5 per lb
  })

  it("a line's own vendor link beats a newer link from another vendor", async () => {
    const own = db.skuMatches.find((m) => m.id === "m_sauce_2")!
    own.vendorKey = vendorMatchKey("Restaurant Depot")
    own.sku = "sku_l_sauce_2"
    const cost = (await fake.pump(() => batchCanonicalCosts("acct_a"))).value.get("ci_sauce")
    expect(cost?.unitCost).toBeCloseTo(1.28)
  })
})

describe("row order is not load-bearing", () => {
  /** Run with the fake returning `mutate`d rows, from a fresh fixture. */
  async function costsWith(mutate: (db: FakeDb) => void) {
    db = buildFixture()
    mutate(db)
    fake = makeFakePrisma(db)
    return describeCostMap((await fake.pump(() => batchCanonicalCosts("acct_a"))).value)
  }

  it("SKU matches in any order: the same conversion", async () => {
    expect(await costsWith((d) => d.skuMatches.reverse())).toEqual(OLD.acct_a.costs)
  })

  it("aliases in any order: the newest of two colliding aliases still wins", async () => {
    expect(await costsWith((d) => d.aliases.reverse())).toEqual(OLD.acct_a.costs)
  })

  it("lines dated the same day in any order: the same line in the window and the alias fallback", async () => {
    expect(await costsWith((d) => d.lines.reverse())).toEqual(OLD.acct_a.costs)
    expect(await costsWith((d) => d.invoices.reverse())).toEqual(OLD.acct_a.costs)
  })

  it("everything reversed at once", async () => {
    expect(
      await costsWith((d) => {
        d.skuMatches.reverse()
        d.aliases.reverse()
        d.lines.reverse()
        d.invoices.reverse()
      }),
    ).toEqual(OLD.acct_a.costs)
  })

  it("the ties are real: each tie row would win if it came first in the stated order", async () => {
    // Received later than inv_a3 -> l_steady_2_early (46 / 10) is ci_steady's cost.
    const steady = await costsWith((d) => {
      d.invoices.find((i) => i.id === "inv_a3_early")!.createdAt = new Date("2026-09-16T00:00:00.000Z")
    })
    const steadyCost = (steady.find((e) => (e as [string])[0] === "ci_steady") as [string, [string, unknown][]])[1]
    expect(Object.fromEntries(steadyCost).sourceLineItemId).toBe("l_steady_2_early")

    // An earlier line number on the same invoice -> l_yield_ln9 is ci_yield's line.
    const yieldRun = await costsWith((d) => {
      d.lines.find((l) => l.id === "l_yield_ln9")!.lineNumber = 2
    })
    const yieldCost = (yieldRun.find((e) => (e as [string])[0] === "ci_yield") as [string, [string, unknown][]])[1]
    expect(Object.fromEntries(yieldCost).sourceLineItemId).toBe("l_yield_ln9")

    // The older Cilantro alias made newest -> its factor (6) prices ci_alias_only.
    const aliasRun = await costsWith((d) => {
      d.aliases.find((a) => a.id === "a_cil_old")!.createdAt = new Date("2026-07-01T00:00:00.000Z")
    })
    const cil = (aliasRun.find((e) => (e as [string])[0] === "ci_alias_only") as [string, [string, unknown][]])[1]
    expect(Object.fromEntries(cil).unitCost).toBe(24 / (2 * 6))

    // c_rom_early's invoice received later -> it prices ci_unpriced_alias.
    const romRun = await costsWith((d) => {
      d.invoices.find((i) => i.id === "inv_a2_early")!.createdAt = new Date("2026-09-09T12:00:00.000Z")
    })
    const rom = (romRun.find((e) => (e as [string])[0] === "ci_unpriced_alias") as [string, [string, unknown][]])[1]
    expect(Object.fromEntries(rom).sourceLineItemId).toBe("c_rom_early")
  })

  it("every read that a choice depends on states a total order, the same one the single-row path uses", async () => {
    await fake.pump(() => batchCanonicalCosts("acct_a"))
    const p = fake.prisma
    expect(p.ingredientSkuMatch.findMany.mock.calls[0][0].orderBy).toEqual(SKU_MATCH_ORDER)
    expect(p.ingredientAlias.findMany.mock.calls[0][0].orderBy).toEqual(ALIAS_ORDER)
    expect(p.invoiceLineItem.findMany.mock.calls[0][0].orderBy).toEqual(INVOICE_LINE_ORDER)
    expect(SKU_MATCH_ORDER).toEqual([{ confirmedAt: "desc" }, { id: "desc" }])
    expect(ALIAS_ORDER).toEqual([{ createdAt: "desc" }, { id: "desc" }])
    expect(INVOICE_LINE_ORDER).toEqual([
      // Last, not Postgres's default first: a bill with no date is never the newest.
      { invoice: { invoiceDate: { sort: "desc", nulls: "last" } } },
      { invoice: { createdAt: "desc" } },
      { invoice: { id: "desc" } },
      { lineNumber: "asc" },
      { id: "asc" },
    ])
    const sql = (p.$queryRaw.mock.calls[0][0] as { strings: readonly string[] }).strings.join("?").replace(/\s+/g, " ")
    expect(sql).toContain(
      'ORDER BY i."invoiceDate" DESC, i."createdAt" DESC, i."id" DESC, li."lineNumber" ASC, li."id" ASC )',
    )
  })

  it("newestAliasByStoreAndName keeps the first alias per store and lowercased name", () => {
    const m = newestAliasByStoreAndName([
      { id: "new", storeId: "s", rawName: "Cilantro" },
      { id: "old", storeId: "s", rawName: "CILANTRO" },
      { id: "other", storeId: "t", rawName: "cilantro" },
    ])
    expect(m.get("s::cilantro")?.id).toBe("new")
    expect(m.get("t::cilantro")?.id).toBe("other")
    expect(m.size).toBe(2)
  })
})

describe("depth and bounds", () => {
  it("is two rounds on a miss, where the old chain was five", async () => {
    expect(OLD.acct_a.rounds).toBe(5)
    const { rounds, log } = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(rounds).toBe(2)
    expect(log).toEqual([
      { name: "CanonicalIngredient.findMany", round: 1 },
      { name: "$queryRaw", round: 1 },
      { name: "IngredientSkuMatch.findMany", round: 1 },
      { name: "IngredientAlias.findMany", round: 1 },
      { name: "InvoiceLineItem.findMany", round: 2 },
    ])
  })

  it("is one round when nothing is left for the alias fallback", async () => {
    const { rounds, log } = await fake.pump(() => batchCanonicalCosts("acct_b"))
    expect(rounds).toBe(1)
    expect(log).toHaveLength(4)
  })

  it("filters every read by the account", async () => {
    await fake.pump(() => batchCanonicalCosts("acct_a"))
    const p = fake.prisma
    expect(p.canonicalIngredient.findMany.mock.calls[0][0].where).toEqual({ accountId: "acct_a" })
    expect(p.ingredientSkuMatch.findMany.mock.calls[0][0].where).toEqual({
      canonicalIngredient: { accountId: "acct_a" },
    })
    expect(p.ingredientAlias.findMany.mock.calls[0][0].where).toEqual({
      canonicalIngredient: { accountId: "acct_a" },
    })
    const sql = p.$queryRaw.mock.calls[0][0] as { strings: string[]; values: unknown[] }
    const text = sql.strings.join("?")
    expect(text).toMatch(/i\."accountId" = \?/)
    expect(text).toMatch(/ANY\(ARRAY\(\s*SELECT c\."id" FROM "CanonicalIngredient" c WHERE c\."accountId" = \?/)
    expect(sql.values.filter((v) => v === "acct_a")).toHaveLength(2)
    const cand = p.invoiceLineItem.findMany.mock.calls[0][0] as unknown as { where: { invoice: { accountId: string } } }
    expect(cand.where.invoice.accountId).toBe("acct_a")
  })

  it("narrows the alias candidates to canonicals still missing a cost, as before", async () => {
    await fake.pump(() => batchCanonicalCosts("acct_a"))
    const cand = fake.prisma.invoiceLineItem.findMany.mock.calls[0][0] as unknown as {
      where: { productName: { in: string[] }; invoice: { storeId: { in: string[] } } }
      take: number
    }
    // ci_beef's alias ("Beef Chuck") is not asked for: ci_beef is priced.
    // Newest alias first (ALIAS_ORDER); the lists' order changes nothing.
    expect(cand.where.productName.in).toEqual([
      "Nothing Sold As This",
      "Parsley",
      "Cilantro Bunch",
      "Romaine Hearts",
      "CILANTRO BUNCH",
    ])
    expect(cand.where.invoice.storeId.in).toEqual(["st_a1", "st_a2", "st_a2", "st_a1", "st_a2"])
    // Five canonicals missing after the FK pass.
    expect(cand.take).toBe(250)
  })
})

describe("saved across requests", () => {
  beforeEach(() => {
    redisOn = true
  })

  it("a hit equals the miss and runs no query", async () => {
    const miss = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(miss.log).toHaveLength(5)
    const key = savedAccountKey(SAVED_COSTS_NAME, "acct_a", buildIdentity(), "0")
    expect(store.has(key)).toBe(true)

    const hit = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(hit.log).toHaveLength(0)
    expect(describeCostMap(hit.value)).toEqual(describeCostMap(miss.value))
    expect(describeCostMap(hit.value)).toEqual(OLD.acct_a.costs)
    // A real Map of real Dates, not JSON leftovers.
    expect(hit.value).toBeInstanceOf(Map)
    expect(hit.value.get("ci_beef")?.asOfDate).toBeInstanceOf(Date)
  })

  it("an empty account is saved too", async () => {
    await fake.pump(() => batchCanonicalCosts("acct_none"))
    const hit = await fake.pump(() => batchCanonicalCosts("acct_none"))
    expect(hit.log).toHaveLength(0)
    expect(hit.value.size).toBe(0)
  })

  it("'now' is filled in when handed out, as an uncached call would", async () => {
    await fake.pump(() => batchCanonicalCosts("acct_a"))
    const later = new Date("2026-12-12T09:00:00.000Z")
    vi.setSystemTime(later)
    const hit = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(hit.log).toHaveLength(0)
    expect(hit.value.get("ci_manual_now")?.asOfDate.toISOString()).toBe(later.toISOString())
    // Real dates stay what they were.
    expect(hit.value.get("ci_manual_updated")?.asOfDate.toISOString()).toBe("2026-07-15T00:00:00.000Z")
  })

  it("a generation bump loads again and sees the write", async () => {
    const before = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(before.value.get("ci_missing")).toBeUndefined()

    // A write through the app's client: the row changes, then the hook bumps.
    db.canonicals.find((c) => c.id === "ci_missing")!.costPerRecipeUnit = 9.5
    const stale = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(stale.log).toHaveLength(0) // not yet bumped: still the saved answer
    await bumpClosedGeneration()

    const after = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(after.log.length).toBeGreaterThan(0)
    expect(after.value.get("ci_missing")?.unitCost).toBe(9.5)
    expect(store.has(savedAccountKey(SAVED_COSTS_NAME, "acct_a", buildIdentity(), "1"))).toBe(true)
  })

  it("accounts never share an entry", async () => {
    await fake.pump(() => batchCanonicalCosts("acct_a"))
    const b = await fake.pump(() => batchCanonicalCosts("acct_b"))
    expect(b.log.length).toBeGreaterThan(0)
    expect(describeCostMap(b.value)).toEqual(OLD.acct_b.costs)
  })

  it("a failed generation read saves nothing and still answers", async () => {
    failGet = true
    const errs = vi.spyOn(console, "error").mockImplementation(() => {})
    const r = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(describeCostMap(r.value)).toEqual(OLD.acct_a.costs)
    expect(store.size).toBe(0)
    errs.mockRestore()
  })

  it("the build is part of the key", () => {
    expect(buildIdentity({ VERCEL_GIT_COMMIT_SHA: "abcdef1234567890" })).toBe("abcdef123456")
    expect(buildIdentity({ VERCEL_DEPLOYMENT_ID: "dpl_xyz" })).toBe("dpl_xyz")
    expect(buildIdentity({})).toBe("local")
  })
})

describe("the JSON round trip is exact", () => {
  it("for the whole fixture", async () => {
    const { value: saved } = await fake.pump(() => loadCanonicalCosts("acct_a"))
    const tripped = JSON.parse(JSON.stringify(saved)) as SavedCanonicalCosts
    expect(describeCostMap(reviveCanonicalCosts(tripped))).toEqual(describeCostMap(reviveCanonicalCosts(saved)))
  })

  it("for numbers JSON cannot carry, through the cache", async () => {
    redisOn = true
    const awkward: Record<string, [number, number]> = {
      ci_manual_prov: [Infinity, 5e-324],
      ci_manual_updated: [NaN, -0],
      ci_manual_now: [-Infinity, 0.1 + 0.2],
    }
    for (const [id, [cost, yieldFactor]] of Object.entries(awkward)) {
      const c = db.canonicals.find((x) => x.id === id)!
      c.costPerRecipeUnit = cost
      c.yieldFactor = yieldFactor
    }
    const miss = await fake.pump(() => batchCanonicalCosts("acct_a"))
    const hit = await fake.pump(() => batchCanonicalCosts("acct_a"))
    expect(hit.log).toHaveLength(0)
    for (const [id, [cost, yieldFactor]] of Object.entries(awkward)) {
      expect(Object.is(miss.value.get(id)!.unitCost, cost)).toBe(true)
      expect(Object.is(hit.value.get(id)!.unitCost, cost)).toBe(true)
      expect(Object.is(hit.value.get(id)!.yieldFactor, yieldFactor)).toBe(true)
    }
  })
})
