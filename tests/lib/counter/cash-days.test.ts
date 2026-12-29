import { describe, expect, it } from "vitest"
import { buildCashView, cashSpan, mondayOf, type CashRow, type DrawerRow } from "@/lib/counter/cash-days"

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
    expect(gap.sentence).toContain("1 store day is not in from Otter yet, so this is too low.")
  })

  it("names a running week as so far, and an older one plainly", () => {
    expect(last(view([])).when).toBe("This week so far")
    expect(last(view([])).sentence).toContain("in cash should be there for Monday, Mar 16 to Sunday, Mar 22, so far.")
    expect(last(view([], { today: "2026-03-23" })).sentence).not.toContain("so far")
    expect(last(view([], { end: "2026-02-04", stores: [stores[1]] })).sentence).toContain("in cash should be there at Hollywood for Monday, Feb 2 to Sunday, Feb 8.")
  })
})

describe("what was counted", () => {
  // 9:05 am in Los Angeles on Mon Mar 16.
  const drawer = (x: Partial<DrawerRow> = {}): DrawerRow => ({
    storeId: "a", openedAt: new Date("2026-03-16T16:05:00Z"), closedAt: null, start: 200, sales: 110, refunds: 10, paidIn: 20, paidOut: 50, counted: 270, ...x,
  })
  const week = (drawers: DrawerRow[], rows = [row("a", "2026-03-16")], limit = 5) =>
    last(view(rows, { stores: [{ ...stores[0], limit }], drawers })).byStore.a

  it("sets a count against its own drawer, starting cash included", () => {
    const [d] = week([drawer({ name: "george ", counted: 258.5, closedAt: new Date("2026-03-17T00:10:00Z") })]).days[0].drawers
    expect(d).toMatchObject({
      when: "George, opened 9:05 am, closed 5:10 pm", should: "$270.00", counted: "$258.50",
      how: "Started with $200.00, then $110.00 in cash orders, $10.00 refunded, $20.00 put in, $50.00 taken out.",
      gap: { text: "$12 short", exact: "$11.50 short", tone: "short" },
    })
  })

  it("marks only what is past the store's own limit, and calls coins a match", () => {
    expect(week([drawer({ counted: 275 })]).days[0].gap).toEqual({ text: "$5 over", exact: "$5.00 over", tone: "ok" })
    expect(week([drawer({ counted: 275 })], undefined, 4).days[0].gap?.tone).toBe("over")
    expect(week([drawer({ counted: 269.7 })]).days[0].gap).toEqual({ text: "Matches", exact: "$0.30 short", tone: "ok" })
  })

  it("never calls an uncounted drawer short", () => {
    const w = week([drawer({ counted: 0, closedAt: new Date("2026-03-17T01:00:00Z") }), drawer({ openedAt: new Date("2026-03-17T16:05:00Z"), start: 0 })])
    expect([w.days[0].gap?.text, w.gap]).toEqual(["Not counted", null])
    expect(w.uncounted).toBe("1 drawer not counted, 1 drawer with no starting cash typed in. They are left out of short and over.")
    const open = week([drawer({ openedAt: new Date("2026-03-18T16:00:00Z"), counted: null })], [row("a", "2026-03-18")])
    expect([open.days[2].gap?.text, open.uncounted]).toEqual(["Still open", null])
  })

  it("does not judge a count when nobody typed the starting cash", () => {
    const w = week([drawer({ start: 0, counted: 270 })])
    expect(w.days[0].gap).toEqual({ text: "Can't tell", exact: "Can't tell", tone: "none" })
    expect([w.gap, w.counted]).toEqual([null, 1])
  })

  it("does not let a short drawer and an over one cancel out", () => {
    const w = week([drawer({ counted: 250 }), drawer({ openedAt: new Date("2026-03-16T23:00:00Z"), counted: 290 })])
    expect(w.days[0].gap?.text).toBe("Short, over")
    expect([w.gap?.text, w.short, w.over]).toEqual(["Evens out", "$20.00", "$20.00"])
    const three = week([drawer({ counted: 264 }), drawer({ openedAt: new Date("2026-03-16T20:00:00Z"), counted: 275 }), drawer({ openedAt: new Date("2026-03-16T23:00:00Z"), counted: 275 })])
    expect(three.days[0].gap?.text).toBe("$6 short")
  })

  it("puts a drawer opened after midnight on the day ahead, and says which day a long one is on (#570)", () => {
    // 1 am Tue in Los Angeles, still in use on Wed.
    const w = week([drawer({ openedAt: new Date("2026-03-17T08:00:00Z"), counted: null })], [row("a", "2026-03-17"), row("a", "2026-03-18", { paidIn: null, paidOut: null })])
    expect(w.days.map((d) => d.drawers.length)).toEqual([0, 1, 0, 0, 0, 0, 0])
    expect([w.days[2].sameAs, w.days[2].noDrawer]).toEqual(["Tue Mar 17", false])
    // Counted, with no closing time from Otter: the same.
    expect(week([drawer({ openedAt: new Date("2026-03-17T09:44:00Z") })], [row("a", "2026-03-17")]).days[1].drawers).toHaveLength(1)
  })

  it("keeps one opened after midnight on the night before when it was done by the morning", () => {
    const late = new Date("2026-03-17T07:21:00Z")
    const closed = week([drawer({ openedAt: late, closedAt: new Date("2026-03-17T09:52:00Z") })])
    const replaced = week([drawer({ openedAt: late }), drawer({ openedAt: new Date("2026-03-17T17:16:00Z") })])
    expect([closed, replaced].map((w) => w.days.slice(0, 2).map((d) => d.drawers.length))).toEqual([[1, 0], [1, 1]])
    // Two opened together for the day ahead stay together.
    const pair = week([drawer({ openedAt: late }), drawer({ openedAt: new Date("2026-03-17T07:26:00Z") })])
    expect(pair.days.slice(0, 2).map((d) => d.drawers.length)).toEqual([0, 2])
  })

  it("says a day's cash went in the last drawer when that one was counted with no closing time", () => {
    const w = week([drawer()], [row("a", "2026-03-16"), row("a", "2026-03-17"), row("a", "2026-03-18", { net: 0, tax: 0 }), row("a", "2026-03-21")])
    expect([1, 2, 5].map((i) => w.days[i].sameAs)).toEqual(["Mon Mar 16", null, null])
  })

  it("opens a day that has a count but no cash sales, and says how the week's counts came out", () => {
    const v = last(view([], { sent: new Set(["a|2026-03-16"]), drawers: [drawer({ counted: 258 })] }))
    expect(v.byStore.a.days[0].sum?.total).toBe(0)
    expect(v.sentence).toContain("Counted drawers were $12.00 short and $0.00 over.")
  })

  it("calls a drawer still open only while it can be, then says it was never counted", () => {
    const running = week([drawer({ counted: null })])
    expect([running.days[0].gap?.text, running.days[1].sameAs, running.uncounted]).toEqual(["Still open", "Mon Mar 16", null])
    const old = view([], { stores: [stores[0]], drawers: [drawer({ openedAt: new Date("2026-03-09T16:05:00Z"), counted: null })] })
    expect(old.weeks[6].byStore.a.days[0].gap?.text).toBe("Not counted")
    expect(last(old).byStore.a.days[0].sameAs).toBeNull()
  })

  it("does not hide an uncounted drawer behind one that matched, or coins past a $0 limit", () => {
    const two = week([drawer({ counted: null, closedAt: new Date("2026-03-16T22:00:00Z") }), drawer({ openedAt: new Date("2026-03-16T23:00:00Z") })])
    expect(two.days[0].gap?.text).toBe("Not counted")
    expect(week([drawer({ counted: 269.7 })], undefined, 0).days[0].gap).toEqual({ text: "$0.30 short", exact: "$0.30 short", tone: "short" })
  })
})
