import { describe, expect, it } from "vitest"
import { buildCashView, cashSpan, mondayOf, type CashRow } from "@/lib/counter/cash-days"

const stores = [
  { id: "a", name: "Chris N Eddys - Glendale", tone: 0 },
  { id: "b", name: "Chris N Eddys - Hollywood", tone: 1 },
]
const row = (storeId: string, day: string, x: Partial<CashRow> = {}): CashRow => ({ storeId, day, net: 100, lost: 0, tax: 10, paidIn: 0, paidOut: 0, ...x })
const view = (rows: CashRow[], over: Partial<Parameters<typeof buildCashView>[0]> = {}) =>
  buildCashView({ stores, rows, sent: new Set(rows.map((r) => `${r.storeId}|${r.day}`)), closed: new Set(), end: "2026-03-18", today: "2026-03-18", ...over })
const last = (v: ReturnType<typeof view>) => v.weeks[v.weeks.length - 1]

describe("cash that should be there", () => {
  it("reads whole Monday to Sunday weeks, a Sunday staying in its own week", () => {
    expect(mondayOf("2026-03-22")).toBe("2026-03-16")
    expect(mondayOf("2026-03-23")).toBe("2026-03-23")
    expect(cashSpan("2026-03-18")).toEqual({ from: "2026-01-26", to: "2026-03-22" })
  })

  it("adds sales, tax and put in, and takes off what was taken out", () => {
    const day = last(view([row("a", "2026-03-16", { net: 200.1, tax: 20.05, paidIn: 40, paidOut: -51 })])).byStore.a.days[0]
    expect(day.sum?.exact).toBe("$209.15")
    expect(day.sum?.steps.map((s) => [s.label, s.text])).toEqual([
      ["Cash sales", "$200.10"], ["Tax on them", "+$20.05"], ["Put in", "+$40.00"], ["Taken out", "−$51.00"],
    ])
  })

  it("shows a day more was taken out than came in as less than nothing", () => {
    const day = last(view([row("a", "2026-03-16", { net: 15.48, tax: 1.51, paidOut: -61.25 })])).byStore.a.days[0]
    expect([day.sum?.short, day.sum?.exact, day.bar]).toEqual(["−$44", "−$44.26", 0])
  })

  it("leaves out the tax of cancelled orders, which Otter keeps in the day's tax", () => {
    const day = last(view([row("a", "2026-03-16", { net: 50, lost: -50, tax: 10 })])).byStore.a.days[0]
    expect(day.sum?.total).toBe(55)
  })

  it("makes a week exactly its days added up, and the page's total its stores", () => {
    const w = last(view([row("a", "2026-03-16", { net: 0.105, tax: 0 }), row("a", "2026-03-17", { net: 0.105, tax: 0 }), row("b", "2026-03-16")]))
    const { sum, days } = w.byStore.a
    expect(sum.total).toBeCloseTo(days.reduce((t, d) => t + (d.sum?.total ?? 0), 0), 10)
    expect(w.total).toBe("$110")
  })

  it("keeps a week's cash out of the week beside it", () => {
    const v = view([row("a", "2026-03-15"), row("a", "2026-03-16", { net: 7, tax: 0 })])
    expect(last(v).byStore.a.sum.total).toBe(7)
    expect(v.weeks[v.weeks.length - 2].byStore.a.sum.total).toBe(110)
  })

  it("says why a day has no figure, or a figure that is not whole", () => {
    const { days, noDrawer } = last(view([
      row("a", "2026-03-16", { paidIn: null, paidOut: null }), row("a", "2026-03-18"),
    ], { closed: new Set(["a|2026-03-17"]) })).byStore.a
    expect(days.map((d) => d.note)).toEqual(["No drawer", "Closed", "So far", null, null, null, null])
    expect(days[0].sum?.total).toBe(110)
    expect(noDrawer).toBe(1)
  })

  it("tells a day without cash from a day Otter has not sent, and says the week is short", () => {
    const w = last(view([row("a", "2026-03-16")], { stores: [stores[0]], sent: new Set(["a|2026-03-16", "a|2026-03-17"]) }))
    expect(w.byStore.a.days.slice(0, 3).map((d) => d.note)).toEqual([null, "No cash", "No data yet"])
    // Today still filling in is not a gap.
    expect(w.byStore.a.missing).toBe(0)
    const gap = last(view([row("a", "2026-03-16")], { stores: [stores[0]] }))
    expect(gap.byStore.a.missing).toBe(1)
    expect(gap.sentence).toContain("1 store day is not in from Otter yet, so it is short.")
  })

  it("names a running week as so far, and an older one plainly", () => {
    expect(last(view([])).when).toBe("This week so far")
    expect(last(view([])).sentence).toContain("in cash should be there for Monday, Mar 16 to Sunday, Mar 22, so far.")
    expect(last(view([], { today: "2026-03-23" })).sentence).not.toContain("so far")
    expect(last(view([], { end: "2026-02-04", stores: [stores[1]] })).sentence).toContain("in cash should be there at Hollywood for Monday, Feb 2 to Sunday, Feb 8.")
  })
})
