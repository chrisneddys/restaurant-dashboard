/**
 * The store analytics strip's Food cost cell, against the shared food rule
 * (`@/lib/counter/food-coverage`): no food posted is a labelled dash, never a
 * 0.0%; a partial food cost keeps its figure and says why.
 */
import { describe, it, expect, vi } from "vitest"

// The adapter module imports `@/lib/prisma` and server actions at load.
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/app/actions/store/crud-actions", () => ({ getStores: vi.fn() }))
vi.mock("@/app/actions/forecasts/menu-engineering-actions", () => ({ getMenuEngineering: vi.fn() }))
vi.mock("@/app/actions/store/pnl-actions", () => ({ getAllStoresPnL: vi.fn() }))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))

import { buildDayBook, buildStoreStatement, buildStoreStrip } from "@/lib/counter/adapters/analytics"
import { comparisonContext } from "@/lib/counter/comparison"
import { primeCost } from "@/lib/counter/prime-cost"
import type { Statement } from "@/lib/counter/statement"

const range = { start: new Date(2026, 10, 9), end: new Date(2026, 10, 15) }
const cmp = comparisonContext("none", null)

function statement(over: Partial<Statement> = {}): Statement {
  const grossSales = over.grossSales ?? 10_000
  const cogsValue = over.cogsValue ?? 3_000
  return {
    grossSales,
    cogsValue,
    laborValue: 2_500,
    cogsMissingDays: 0,
    uncostedSales: 0,
    prime: primeCost({ grossSales, cogsValue, laborValue: 2_500 }),
    ...over,
  } as Statement
}

const food = (s: Statement) => buildStoreStrip(s, 400, cmp, range).cells.find((c) => c.label === "Food cost")

describe("store analytics — Food cost cell", () => {
  it("prints the food share and its dollars when food is whole", () => {
    const cell = food(statement())
    expect(cell?.value).toBe("30.0%")
    expect(cell?.delta).toBe("$3,000")
  })

  it("prints a labelled dash, not 0.0%, when no food cost is posted", () => {
    const cell = food(statement({ cogsValue: 0 }))
    expect(cell?.value).toBe("—")
    expect(cell?.delta).toBe("no food cost posted")
  })

  it("keeps a partial figure and says what is missing, in the plain page's words", () => {
    const cell = food(statement({ cogsMissingDays: 2, uncostedSales: 1_000 }))
    expect(cell?.value).toBe("30.0%")
    expect(cell?.delta).toBe("$3,000 · partial · 2 days with no food cost · 10% of sales not fully costed")
  })

  it("puts the same cell on the phone", () => {
    const strip = buildStoreStrip(statement({ cogsValue: 0 }), 400, cmp, range)
    expect(strip.phoneCells.find((c) => c.label === "Food cost")?.value).toBe("—")
  })
})

describe("store analytics — a day still missing its labor or food (#482)", () => {
  const book = (over: { food?: number; labor?: number }) => {
    const rows = [
      { code: "TOTAL_SALES", label: "Sales", values: [4_000], percents: [1] },
      { code: "6100", label: "Food", values: [-(over.food ?? 1_200)], percents: [0] },
      { code: "6200", label: "Labor", values: [-(over.labor ?? 1_000)], percents: [0] },
    ]
    const p = { ...statement(), rows, periods: [{ label: "Mon Nov 9" }] } as unknown as Statement
    return buildDayBook(p, range, new Map()).rows[0]
  }

  it("dashes the missing one and food and labor together, and keeps the one it has", () => {
    expect(book({})).toMatchObject({ food: "30.0%", labor: "25.0%", prime: "55.0%" })
    expect(book({ labor: 0 })).toMatchObject({ food: "30.0%", labor: "—", prime: "—", over: false })
    expect(book({ food: 0 })).toMatchObject({ food: "—", labor: "25.0%", prime: "—", over: false })
  })

  it("dashes it on the store's statement too, but not when there were no sales", () => {
    const line = (s: Statement, label: string) => buildStoreStatement(s).rows.find((r) => r.label === label)?.value
    const s = (over: Partial<Statement>) => statement({ commissions: 0, commission: { unknownOrders: 0 } as Statement["commission"], occupancy: 0, otherOperating: 0, bottomLine: 0, laborMissingDays: 0, ...over })
    expect([line(s({ laborValue: 0 }), "Labor"), line(s({ laborValue: 0 }), "Food")]).toEqual(["—", "−$3,000"])
    expect(line(s({ laborValue: 0, grossSales: 0 }), "Labor")).toBe("−$0")
  })
})
