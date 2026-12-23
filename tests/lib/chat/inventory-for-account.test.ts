/**
 * What the chat says about stock is what the Inventory page says: the page's
 * own lines, by account (the Ask brief is rebuilt with no signed-in session).
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
const loadLines = vi.fn()
vi.mock("@/lib/counter/adapters/inventory-shelf", () => ({ loadStoresLines: (...a: unknown[]) => loadLines(...a) }))
vi.mock("@/app/actions/inventory/coverage-health-actions", () => ({ getInventoryCoverageHealth: vi.fn() }))

const { loadInventoryStatus } = await import("@/lib/chat/tools/inventory")

const line = (ingredientId: string, name: string, state: string, more: object = {}) => ({
  ingredientId, name, state, stateText: state === "out" ? "Out" : state === "order_now" ? "Order today" : "Fine",
  typed: "2 cases", amount: "40 lb", order: null, when: null, runsOut: null, daysLeft: null, vendor: "Sysco", from: null, note: null, ...more,
})
const STORES = [{ id: "s1", name: "Hollywood" }, { id: "s2", name: "Glendale" }]

beforeEach(() => {
  loadLines.mockReset().mockResolvedValue([
    {
      lines: [
        line("beef", "Beef", "ok", { daysLeft: 6 }),
        line("beef", "Beef", "order_now", { order: "3 cases" }),
        line("buns", "Buns", "order_soon", { when: "Order by Thu, Dec 24" }),
        line("fry", "Fries", "ok"),
      ],
      lastCount: { day: "Sun, Dec 20", ago: "2 days ago" },
      toOrder: 1,
    },
    { lines: [line("beef", "Beef", "not_counted", { typed: null, amount: null })], lastCount: null, toOrder: null },
  ])
})

describe("loadInventoryStatus", () => {
  it("reads every store in one load, by the account it was given", async () => {
    await loadInventoryStatus("acct-A", STORES)
    expect(loadLines).toHaveBeenCalledTimes(1)
    expect(loadLines.mock.calls[0].slice(0, 2)).toEqual(["acct-A", ["s1", "s2"]])
  })

  it("lists an item counted at two stops once, by its worst line, and keeps the page's words and count", async () => {
    const [h] = await loadInventoryStatus("acct-A", STORES)
    expect(h.items.map((i) => [i.item, i.state, i.order])).toEqual([
      ["Beef", "Order today", "3 cases"],
      ["Buns", "Order by Thu, Dec 24", null],
      ["Fries", "Fine", null],
    ])
    expect(h).toMatchObject({ toOrderNow: 1, toOrderSoon: 1, lastCount: { day: "Sun, Dec 20" } })
  })

  it("says nothing about a store nobody counted, and never zero", async () => {
    const [, g] = await loadInventoryStatus("acct-A", STORES)
    expect(g).toMatchObject({ toOrderNow: null, toOrderSoon: null, lastCount: null })
  })

  it("finds one thing by a plain word, plural or not", async () => {
    const [h] = await loadInventoryStatus("acct-A", STORES, { item: "bun" })
    expect(h.items.map((i) => i.item)).toEqual(["Buns"])
  })
})
