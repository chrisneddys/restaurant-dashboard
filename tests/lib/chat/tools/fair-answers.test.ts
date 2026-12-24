/*
 * Answers that used to be wrong without looking wrong: today against a full
 * day, a week against the wrong weekdays, a bill counted twice, and the older
 * of two orders with one number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/chat/owner-scope", () => ({
  assertOwnerOwnsStores: vi.fn(async (_a: string, ids: string[] | null) => ids ?? ["s1", "s2"]),
}))

import { compareSales } from "@/lib/chat/tools/sales"
import { comparisonSpan } from "@/lib/chat/tools/pnl"
import { getInvoiceSpend, getItemSpend, itemWords } from "@/lib/chat/tools/invoices"
import { getOrderById } from "@/lib/chat/tools/orders"
import { getRatings } from "@/lib/chat/tools/ratings"
import type { ChatToolContext } from "@/lib/chat/tools/types"

const day = (d: string) => new Date(`${d}T00:00:00.000Z`)
const ctxWith = (prisma: object) => ({ accountId: "acct-A", ownerId: "u1", prisma, activeTools: null }) as unknown as ChatToolContext

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-22T22:30:00Z")) // Tue Dec 22, 2:30 pm in LA
})
afterEach(() => vi.useRealTimers())

describe("compareSales with today in it", () => {
  const hours = (d: string, net: number) => [10, 11, 12, 13, 14, 18].map((hour) => ({ date: day(d), hour, netSales: net, orderCount: 2 }))

  it("cuts both days at the last finished hour that synced", async () => {
    const findMany = vi.fn(async () => [...hours("2026-12-22", 110).slice(0, 5), ...hours("2026-12-15", 100)])
    const r = await compareSales.execute(
      { periodA: { from: "2026-12-22", to: "2026-12-22" }, periodB: { from: "2026-12-15", to: "2026-12-15" } },
      ctxWith({ otterHourlySummary: { findMany } }),
    )
    // Hours 10 to 13 on each side: 2 pm is still filling, 6 pm has not happened.
    expect(r.periodA.net).toBe(440)
    expect(r.periodB.net).toBe(400)
    expect(r.delta.netPctChange).toBeCloseTo(0.1)
    expect(r.periodA.gross).toBeNull()
    expect(r.note).toContain("2 pm")
  })

  it("gives no percent when there are no hours to compare", async () => {
    const r = await compareSales.execute(
      { periodA: { from: "2026-12-22", to: "2026-12-22" }, periodB: { from: "2026-12-15", to: "2026-12-15" } },
      ctxWith({ otterHourlySummary: { findMany: async () => hours("2026-12-15", 100) } }),
    )
    expect(r.delta.netPctChange).toBeNull()
    expect(r.periodA.net).toBeNull()
  })
})

describe("comparisonSpan", () => {
  const span = (a: string, b: string) => {
    const s = comparisonSpan(day(a), day(b), "2026-12-22")
    return s && [s.current.from, s.current.to, s.prior.from, s.prior.to].map((d) => d.toISOString().slice(0, 10))
  }
  it("compares a weekend with the weekend before", () => {
    expect(span("2026-12-18", "2026-12-20")).toEqual(["2026-12-18", "2026-12-20", "2026-12-11", "2026-12-13"])
  })
  it("leaves today out of both sides", () => {
    expect(span("2026-12-21", "2026-12-22")).toEqual(["2026-12-21", "2026-12-21", "2026-12-14", "2026-12-14"])
    expect(span("2026-12-22", "2026-12-22")).toBeNull()
  })
  it("goes to the span right before for anything longer", () => {
    expect(span("2026-12-01", "2026-12-14")).toEqual(["2026-12-01", "2026-12-14", "2026-11-17", "2026-11-30"])
  })
})

describe("invoice money", () => {
  it("leaves refused and duplicate copies out of spend", async () => {
    const findMany = vi.fn(async (_q: { where: Record<string, unknown> }) => [])
    await getInvoiceSpend.execute({ dateRange: { from: "2026-12-01", to: "2026-12-22" } }, ctxWith({ invoice: { findMany } }))
    expect(findMany.mock.calls[0][0].where.status).toEqual({ not: "REJECTED" })
  })

  it("adds up every line of one item, credits off, and says what matched", async () => {
    const line = (productName: string, extendedPrice: number, ci: { id: string; name: string } | null, store = "Glendale") => ({
      productName, extendedPrice, invoiceId: `${productName}${extendedPrice}`, canonicalIngredient: ci,
      invoice: { vendorName: "Premier", invoiceDate: day("2026-12-10"), store: { name: store } },
    })
    const beef = { id: "ci1", name: "ground beef" }
    const findMany = vi.fn(async (_q: { where: { invoice: Record<string, unknown> } }) => [
      line("BEEF GRND 73/27", 400, beef), line("BEEF GRND 73/27", 100, beef, "Hollywood"), line("BEEF GROUND CREDIT", -50, null),
    ])
    const r = await getItemSpend.execute(
      { item: "ground beef", dateRange: { from: "2026-12-01", to: "2026-12-22" } },
      ctxWith({ invoiceLineItem: { findMany } }),
    )
    expect(r.totalAmount).toBe(450)
    expect(r.products.map((p) => [p.name, p.amount])).toEqual([["Ground beef", 500], ["BEEF GROUND CREDIT", -50]])
    expect(r.byStore).toEqual([{ store: "Glendale", amount: 350 }, { store: "Hollywood", amount: 100 }])
    expect(findMany.mock.calls[0][0].where.invoice).toMatchObject({ accountId: "acct-A", status: { not: "REJECTED" } })
  })

  it("matches plurals", () => {
    expect(itemWords("the buns")).toEqual([["bun"]])
    expect(itemWords("tomatoes")).toEqual([["tomato"]])
    expect(itemWords("beef patties")).toEqual([["beef"], ["patties", "patty"]])
    // Never "fr", which is in "frozen".
    expect(itemWords("fries")).toEqual([["fries", "fry"]])
    expect(itemWords("cheese")).toEqual([["cheese"]])
  })
})

describe("getOrderById", () => {
  it("drops the #, ignores case, takes the newest and says there are others", async () => {
    const order = (id: string, d: string) => ({
      id, storeId: "s1", platform: "doordash", externalDisplayId: "3926DEFE", referenceTimeLocal: new Date(`${d}T19:00:00Z`),
      subtotal: 20, discount: 0, commission: 0, tax: 0, tip: 0, total: 20, items: [],
    })
    const findMany = vi.fn(async (_q: { where: { OR: unknown[] } }) => [order("new", "2026-12-20"), order("old", "2026-10-02")])
    const r = await getOrderById.execute({ orderId: "#3926defe" }, ctxWith({ otterOrder: { findMany } }))
    expect(findMany.mock.calls[0][0].where.OR).toContainEqual({ externalDisplayId: { equals: "3926defe", mode: "insensitive" } })
    expect(r.id).toBe("new")
    expect(r.otherMatches?.map((o) => o.id)).toEqual(["old"])
  })
})

describe("getRatings newest", () => {
  it("reads every review on record, newest first, and dates it in Los Angeles", async () => {
    const findMany = vi.fn(async (_q: { where: Record<string, unknown>; orderBy: unknown }) => [
      { id: "r1", storeId: "s1", rating: 5, reviewText: "Great", platform: "DoorDash", reviewedAt: new Date("2026-12-22T03:00:00Z"), storeName: "Hollywood", orderItemNames: null },
    ])
    const r = await getRatings.execute({ view: "reviews", sort: "newest", limit: 1 }, ctxWith({ otterRating: { findMany } }))
    expect(findMany.mock.calls[0][0].where).not.toHaveProperty("reviewedAt")
    expect(findMany.mock.calls[0][0].orderBy).toEqual({ reviewedAt: "desc" })
    if (r.view !== "reviews") throw new Error("reviews")
    expect(r.reviews[0]).toMatchObject({ reviewId: "r1", reviewedAt: "2026-12-21" })
  })
})
