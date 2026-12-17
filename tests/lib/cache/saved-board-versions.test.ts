// Saved Inventory boards and Decisions loads. The money property: after any
// write a board reads (a count line, a waste entry, an invoice, the hourly
// sales sync, a decision logged, the nightly ML run), the next look never
// shows the board from before it. The other half: a count walk's taps must
// not throw away every saved P&L figure.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

const store = new Map<string, unknown>()
let incrCalls = 0
const fakeRedis = {
  async get(k: string) {
    return store.has(k) ? store.get(k) : null
  },
  async mget(...keys: string[]) {
    return keys.map((k) => (store.has(k) ? store.get(k) : null))
  },
  async incr(k: string) {
    incrCalls++
    const n = Number(store.get(k) ?? 0) + 1
    store.set(k, n)
    return n
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown) {
        ops.push(() => store.set(k, v))
        return p
      },
      incr(k: string) {
        ops.push(() => store.set(k, Number(store.get(k) ?? 0) + 1))
        return p
      },
      expire() {
        return p
      },
      sadd() {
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
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => fakeRedis }))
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
import {
  INVENTORY_BOARD_SHAPE,
  DECISIONS_SHAPE,
  DECISIONS_TTL,
  INVENTORY_TTL,
  bumpClosedGeneration,
  bumpDecisionsGeneration,
  decisionsVersion,
  isDecisionsWrite,
  bumpDays,
  bumpInventoryGeneration,
  closedRangeVersion,
  inventoryVersion,
  isFigureWrite,
  isInventoryWrite,
  savedBoardKey,
  savedDecisionsKey,
} from "@/lib/cache/closed-range"

beforeEach(() => {
  store.clear()
  incrCalls = 0
  vi.useFakeTimers({ toFake: ["Date"] })
  // 10:00 in Los Angeles on Mon 2026-11-16.
  vi.setSystemTime(new Date("2026-11-16T18:00:00Z"))
})
afterEach(() => vi.useRealTimers())

describe("isInventoryWrite", () => {
  it("counts writes to the inventory's own models, and only writes", () => {
    expect(isInventoryWrite("StockCountLine", "create")).toBe(true)
    expect(isInventoryWrite("InventoryAdjustment", "createMany")).toBe(true)
    expect(isInventoryWrite("CountItem", "delete")).toBe(true)
    expect(isInventoryWrite("StockCountLine", "findMany")).toBe(false)
  })

  it("leaves figure models and raw writes to the global generation", () => {
    // Both still move a board's version: it reads the global generation too.
    expect(isInventoryWrite("Invoice", "create")).toBe(false)
    expect(isInventoryWrite(undefined, "$executeRaw")).toBe(false)
    expect(isFigureWrite(undefined, "$executeRaw")).toBe(true)
  })

  it("a count tap is not a figure write, so saved P&L figures survive it", async () => {
    expect(isFigureWrite("StockCountLine", "create")).toBe(false)
    const before = await closedRangeVersion("2026-11-09", "2026-11-15")
    await bumpInventoryGeneration()
    expect(await closedRangeVersion("2026-11-09", "2026-11-15")).toBe(before)
  })
})

describe("inventoryVersion", () => {
  it("moves on an inventory write, a figure write, and a sync of a recent day", async () => {
    const v0 = await inventoryVersion()
    await bumpInventoryGeneration()
    const v1 = await inventoryVersion()
    expect(v1).not.toBe(v0)
    await bumpClosedGeneration()
    const v2 = await inventoryVersion()
    expect(v2).not.toBe(v1)
    await bumpDays(["2026-11-16"]) // the hourly sync wrote today
    const v3 = await inventoryVersion()
    expect(v3).not.toBe(v2)
    await bumpDays(["2026-10-20"]) // inside Bought vs sold's weeks
    expect(await inventoryVersion()).not.toBe(v3)
  })

  it("ignores a day older than the boards read", async () => {
    const v0 = await inventoryVersion()
    await bumpDays(["2026-08-01"])
    expect(await inventoryVersion()).toBe(v0)
  })

  it("never carries a board across midnight in Los Angeles", async () => {
    const v0 = await inventoryVersion()
    vi.setSystemTime(new Date("2026-11-17T08:30:00Z")) // 00:30 on the 17th in LA
    expect(await inventoryVersion()).not.toBe(v0)
  })
})

describe("a saved board", () => {
  const look = async (load: () => Promise<{ onHand: number }>) =>
    cached(savedBoardKey("week", "acct", (await inventoryVersion())!), INVENTORY_TTL, [], load)

  it("is served until a count is saved, then built again", async () => {
    const load = vi.fn(async () => ({ onHand: 4 }))
    expect(await look(load)).toEqual({ onHand: 4 })
    expect(await look(load)).toEqual({ onHand: 4 })
    expect(load).toHaveBeenCalledTimes(1)

    // A count line is written, and the hook bumps after it.
    load.mockResolvedValue({ onHand: 9 })
    await bumpInventoryGeneration()
    expect(await look(load)).toEqual({ onHand: 9 })
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe("bumpInventoryGeneration", () => {
  it("coalesces a batch save into at most two INCRs", async () => {
    await Promise.all(Array.from({ length: 40 }, () => bumpInventoryGeneration()))
    expect(incrCalls).toBeLessThanOrEqual(2)
    expect(incrCalls).toBeGreaterThanOrEqual(1)
  })
})

describe("a board saved by older code", () => {
  it("is never read: the key carries the board's shape, and the shape is past #340's unversioned key", async () => {
    const version = (await inventoryVersion())!
    // What #340 saved, under its own key, with its own rows.
    const old = `counter:inventory:missing:acct:${version}`
    expect(INVENTORY_BOARD_SHAPE).toBeGreaterThanOrEqual(2)
    expect(savedBoardKey("missing", "acct", version)).not.toBe(old)
    expect(savedBoardKey("missing", "acct", version)).toContain(`:v${INVENTORY_BOARD_SHAPE}:`)

    await cached(old, INVENTORY_TTL, [], async () => ({ rows: [{ id: "beef", shortBy: 4 }] }))
    const load = vi.fn(async () => ({ rows: [{ id: "beef", short: 4, rough: false }] }))
    const board = await cached(savedBoardKey("missing", "acct", version), INVENTORY_TTL, [], load)
    expect(load).toHaveBeenCalledTimes(1)
    expect(board).toEqual({ rows: [{ id: "beef", short: 4, rough: false }] })
  })
})

describe("every change the boards read moves their version", () => {
  // The models the Inventory boards read since the shared item flow (2026-12-09):
  // counts and their lines, the count list and its layers, waste and other
  // adjustments, invoices and their status, recipes (the Recipes screen re-saves
  // them), mappings, the ingredient's trim fields (yieldFactor/yieldMeasuredAt/
  // yieldSpread/yieldNote on CanonicalIngredient), lead times, the model state,
  // and sales.
  const READ = [
    "StockCount", "StockCountLine", "CountItem", "InventoryAdjustment", "VendorLeadTime", "IngredientModelState", "CrewMember",
    "StockTransfer", "StockTransferDismissal",
    "Invoice", "InvoiceLineItem", "Recipe", "RecipeIngredient", "CanonicalIngredient", "IngredientSkuMatch", "IngredientAlias",
    "OtterItemMapping", "OtterSubItemMapping", "OtterMenuItem", "OtterOrder", "OtterOrderItem", "OtterOrderSubItem", "OtterDailySummary", "Store",
  ]
  it.each(READ)("a write to %s bumps a counter in the board version", (model) => {
    for (const op of ["create", "update", "upsert", "delete", "updateMany"]) {
      expect(isFigureWrite(model, op) || isInventoryWrite(model, op)).toBe(true)
    }
  })

  it("a recipe re-save moves the version", async () => {
    const v0 = await inventoryVersion()
    expect(isFigureWrite("RecipeIngredient", "update")).toBe(true)
    await bumpClosedGeneration()
    expect(await inventoryVersion()).not.toBe(v0)
  })
})

describe("decisionsVersion", () => {
  it("moves on a decision logged, a count, a figure write and a recent sync", async () => {
    const seen = new Set([await decisionsVersion()])
    for (const write of [
      () => bumpDecisionsGeneration(), // a decision logged, or the ML run reported in
      () => bumpInventoryGeneration(), // run-out reads the shelf
      () => bumpClosedGeneration(), // an invoice, a recipe
      () => bumpDays(["2026-11-16"]), // the hourly sync wrote today
      () => bumpDays(["2026-09-20"]), // inside labour history's 60 days
    ]) {
      await write()
      const v = await decisionsVersion()
      expect(seen.has(v)).toBe(false)
      seen.add(v)
    }
  })

  it("ignores a day older than Decisions reads", async () => {
    const v0 = await decisionsVersion()
    await bumpDays(["2026-08-01"])
    expect(await decisionsVersion()).toBe(v0)
  })

  it("is not moved by Decisions' own writes into an Inventory board's version", async () => {
    const inv = await inventoryVersion()
    await bumpDecisionsGeneration()
    expect(await inventoryVersion()).toBe(inv)
  })

  it("a saved view is loaded again once the nightly ML run has reported in", async () => {
    const look = async (load: () => Promise<{ verdict: string }>) =>
      cached(savedDecisionsKey("view", "acct:all", (await decisionsVersion())!), DECISIONS_TTL, [], load)
    const load = vi.fn(async () => ({ verdict: "old forecast" }))
    await look(load)
    await look(load)
    expect(load).toHaveBeenCalledTimes(1)
    load.mockResolvedValue({ verdict: "new forecast" })
    await bumpDecisionsGeneration()
    expect(await look(load)).toEqual({ verdict: "new forecast" })
  })
})

describe("isDecisionsWrite", () => {
  it("counts writes to what Decisions reads beyond figures and inventory", () => {
    expect(isDecisionsWrite("DecisionLog", "create")).toBe(true)
    expect(isDecisionsWrite("Alert", "upsert")).toBe(true)
    expect(isDecisionsWrite("DecisionVerdict", "upsert")).toBe(true)
    expect(isDecisionsWrite("DecisionLog", "findMany")).toBe(false)
    expect(isDecisionsWrite("StockCountLine", "create")).toBe(false)
  })
})

describe("a Decisions load saved by older code", () => {
  it("is keyed by its shape, so a deploy that changes the shape never reads it", async () => {
    const version = (await decisionsVersion())!
    const key = savedDecisionsKey("view", "acct:all", version)
    expect(key).toContain(`:v${DECISIONS_SHAPE}:`)
    // The Inventory boards and Decisions never share a key.
    expect(key).not.toBe(savedBoardKey("view", "acct:all", version))
  })
})
