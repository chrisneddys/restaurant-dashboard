// Inventory home: the sentences and sums the screens are built from, on the
// real cases an independent review found wrong (2026-12-07).
import { describe, expect, it } from "vitest"
import {
  ALL, finishText, finishTextMany, foundSay, invoicesMissing, missingMarkSay, noInvoiceWeeks, rowSay, itemFinding, itemVerdict, missingLine, missingNote, orderDoubt, orderDoubtSay, orderLine, pairTotals,
  rowWorking, saveSay, trimApplies, vendorWhen, type ItemStoreLook, type MissingBoard, type MissingRow, type OrderBoard, type OrderStore,
} from "@/lib/counter/inventory-home"
import type { BvsScope } from "@/lib/counter/bought-vs-sold"

const look = (name: string, cameIn: number[], used: number[]): ItemStoreLook => {
  const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)
  const noInvoiceWeeks = cameIn.filter((q, i) => q === 0 && used[i] > 0).length
  return { id: name, name, cameIn: sum(cameIn), used: sum(used), weeks: { cameIn, used }, noInvoiceWeeks, verdict: itemVerdict(sum(cameIn), sum(used), "cases", noInvoiceWeeks, cameIn.length) }
}

describe("an item's finding", () => {
  // House sauce cups, 9 Nov to 6 Dec 2026.
  const cups = [look("Glendale", [0, 4, 7, 0], [7.6, 7.2, 5.6, 5.9]), look("Hollywood", [25, 30, 15, 16], [12, 12, 10, 12]), look("Van Nuys", [4, 4, 33, 0], [8.1, 14, 9.7, 9.3])]

  it("says which way the weeks ran and gives the totals, with no multiple the weeks do not hold", () => {
    const f = itemFinding(cups, "cases")!
    expect(f.lead).toBe("More came in at Hollywood than it used, every week")
    expect(f.detail).toBe("86 cases in and 46 cases used over the 4 weeks (25, 30, 15, 16 cases in; 12, 12, 10, 12 cases used).")
    expect(`${f.lead} ${f.detail}`).not.toMatch(/twice|double|half/i)
  })

  it("never reads a week with no invoice as a store using more than it brought in", () => {
    const f = itemFinding(cups, "cases")!
    expect(f.gaps).toBe("Glendale has no invoice on file for 2 of 4 weeks and Van Nuys has no invoice on file for 1 of 4 weeks, so what they used can't be set against what came in.")
    expect(cups[0].verdict).toBe("No invoice on file for 2 of 4 weeks")
    expect(cups[2].verdict).toBe("No invoice on file for 1 of 4 weeks")
  })

  it("Lettuce at Van Nuys: three weeks with no invoice is said as that, and nothing about how much it used", () => {
    const lettuce = [look("Van Nuys", [0, 0, 0, 2.4], [5, 6, 5, 6])]
    const f = itemFinding(lettuce, "cases")!
    expect(f.lead).toBeNull()
    expect(f.gaps).toBe("Van Nuys has no invoice on file for 3 of 4 weeks, so what it used can't be set against what came in.")
    expect(JSON.stringify(f)).not.toMatch(/used more|every week/)
  })

  it("says \"every week\" only when it is every week", () => {
    const f = itemFinding([look("Hollywood", [25, 8, 15, 16], [12, 12, 10, 12])], "cases")!
    expect(f.lead).toBe("More came in at Hollywood than it used, 3 weeks of 4")
    const less = itemFinding([look("Glendale", [2, 3, 2, 3], [7, 7, 6, 6])], "cases")!
    expect(less.lead).toBe("Glendale used more than came in, every week")
  })

  it("says nothing when the stores are about even and every week has an invoice", () => {
    expect(itemFinding([look("Hollywood", [10, 10, 10, 10], [10, 10, 10, 10.5])], "cases")).toBeNull()
  })

  it("gives what the inventory found in the sheet's own box, so every number has its unit", () => {
    const row = { expected: 2886, found: 2160, untold: false }
    expect(foundSay("Hollywood", "2026-12-07T17:41:00Z", row, { label: "cases", per: 180 })).toBe("Hollywood's inventory on Mon Dec 7 found 12 cases, 4 cases fewer than expected.")
    expect(foundSay("Hollywood", "2026-12-07T17:41:00Z", { expected: -5, found: 3, untold: true }, { label: "cases", per: 1 })).toBeNull()
  })

  it("says one box as one box, never \"1 boxes\"", () => {
    expect(foundSay("Hollywood", "2026-12-07T17:41:00Z", { expected: 0, found: 12, untold: false }, { label: "boxes", per: 12 })).toBe("Hollywood's inventory on Mon Dec 7 found 1 box, 1 box more than expected.")
    expect(itemVerdict(5, 4, "boxes")).toBe("1 box more came in")
    expect(itemVerdict(4, 5, "cases")).toBe("1 case more was used")
    expect(itemVerdict(6, 4, "boxes")).toBe("2 boxes more came in")
  })
})

describe("invoices missing", () => {
  const scope = (id: string, rows: Array<[string, number[], number[]]>) =>
    ({ id, name: id, rows: rows.map(([ingredientId, bought, sold]) => ({ ingredientId, weekly: { bought, sold, said: "" } })) }) as never as BvsScope

  it("counts a week with sales and no invoice, and marks a row from two such weeks", () => {
    expect(noInvoiceWeeks({ bought: [0, 3, 0, 2], sold: [4, 4, 4, 0] })).toBe(2)
    expect(noInvoiceWeeks(null)).toBe(0)
    const hw = scope("s_hw", [["peppers", [0, 0, 0, 0], [532, 552, 542, 574]], ["buns", [0, 5, 5, 5], [4, 4, 4, 4]]])
    const vn = scope("s_vn", [["peppers", [6, 0, 6, 6], [5, 5, 5, 5]], ["cups", [0, 0, 1, 1], [1, 1, 1, 1]]])
    expect([...invoicesMissing(hw, [hw, vn])]).toEqual(["peppers"])
    // All stores: any store's own weeks mark the company's row.
    expect([...invoicesMissing({ id: ALL } as BvsScope, [hw, vn])].sort()).toEqual(["cups", "peppers"])
  })

  it("gives no dollar figure for a marked row, and says how many are marked", () => {
    expect(rowSay({ basis: { dollars: -4839 } } as never, true)).toEqual({ amount: "", words: "invoices missing" })
    expect(missingMarkSay(0)).toBeNull()
    expect(missingMarkSay(3)).toContain("3 rows are marked")
    expect(missingMarkSay(3)).toContain("they are left out of the totals")
    expect(missingMarkSay(1)).toContain("it is left out of the totals")
  })
})

describe("not accounted for", () => {
  const row = (name: string, expected: number, found: number, dollars: number | null): MissingRow => ({
    ingredientId: name, name, rawName: name, hasPhoto: false, unit: "each", expected, found, dollars, linked: true, untold: expected < 0,
    start: expected + 5, cameIn: 0, rough: false, sold: 5, trim: { state: "not_measured" }, trimApplies: false, thrownOut: 0, otherLogged: 0, withinSpread: null, spread: null, trimNote: null, enough: null,
  })
  // Hollywood's shape: shortages, one honest overage, and items whose expected amount is below zero.
  const rows = [row("cups", 2886, 2160, 487), row("oil", 245, 70, 214.25), row("beef", 80, 100, -60), row("20 oz cups", -1303, 900, -700), row("Fries", -132, 60, -300), row("paper", 10, 4, null)]

  it("leaves an item with a negative expected amount out of both figures, and says how many", () => {
    expect(pairTotals(rows)).toEqual({ shortDollars: 701.25, shortItems: 2, extraDollars: 60, compared: 4, leftOut: 2 })
    const board: MissingBoard = { list: 29, stores: [{ id: "hw", name: "Hollywood", open: false, pair: { fromAt: "2026-11-27T22:39:00Z", toAt: "2026-12-07T17:41:00Z", wasteEntries: 0, rows, ...pairTotals(rows) } }] }
    expect(missingNote(board, board.stores[0])).toContain("6 of 29 items on both inventories (2 can't be worked out).")
    expect(missingLine(board, "hw")).toMatchObject({ answer: "$701 short", sub: "Nov 27 to Dec 7 · $60 more than expected", sure: "rough" })
  })

  it("never shows a negative expected amount: the row says why there is no sum", () => {
    expect(rowWorking(rows[3])).toBe("can't tell: more was used than the app knows came in")
    expect(rowWorking(rows[0])).toBe("expected 2,886, found 2,160")
    expect(rows.map(rowWorking).join(" ")).not.toContain("−")
  })

  it("says which figure is missing when sold or came in is not known, and quotes no amount", () => {
    const noRecipe = { ...row("napkins", 0, 40, null), expected: null, sold: null, untold: true }
    const noBills = { ...row("lettuce", 0, 6, null), expected: null, cameIn: null, untold: true }
    expect(rowWorking(noRecipe)).toBe("can't tell: no recipe uses it yet, so nothing sold can be taken off")
    expect(rowWorking(noBills)).toBe("can't tell: what came in isn't known from the invoices")
    expect(foundSay("Hollywood", "2026-12-07T17:41:00Z", noBills, { label: "cases", per: 1 })).toBeNull()
    expect(pairTotals([row("cups", 10, 4, 6), noRecipe, noBills])).toMatchObject({ shortDollars: 6, compared: 1, leftOut: 2 })
  })

  it("is an unknown, not $0, when nothing kept has a price", () => {
    expect(pairTotals([row("paper", 10, 4, null), row("x", -1, 4, -5)])).toMatchObject({ shortDollars: null, extraDollars: 0, compared: 1, leftOut: 1 })
  })

  it("never says $0 short: with nothing compared short it says none short of how many, and how many it can't tell", () => {
    // Glendale on 2026-12-09: the only priced rows it could compare were over, and one it could not do the sum for.
    const over = [row("beef", 80, 100, -60), row("buns", 40, 44, -3), row("20 oz cups", -1303, 900, -700)]
    const pair = { fromAt: "2026-11-30T22:39:00Z", toAt: "2026-12-07T17:41:00Z", wasteEntries: 0, rows: over, ...pairTotals(over) }
    expect(pair.shortDollars).toBe(0)
    const board: MissingBoard = { list: 29, stores: [{ id: "gl", name: "Glendale", open: false, pair }] }
    const line = missingLine(board, "gl")
    expect(line.answer).toBe("None short of 2 compared · 1 can't tell")
    expect(line.answer).not.toContain("$0")
    expect(missingLine(board, ALL).answer).toBe("None short of 2 compared · 1 can't tell · Glendale")
    const clean = { ...pair, rows: over.slice(0, 2), ...pairTotals(over.slice(0, 2)) }
    expect(missingLine({ list: 29, stores: [{ id: "gl", name: "Glendale", open: false, pair: clean }] }, "gl").answer).toBe("None short of 2 compared")
    // Thirty cents short in all rounds to no dollars: still "None short", never "$0 short".
    const cents = [row("salt", 10, 9.7, 0.3), row("beef", 80, 100, -60)]
    const tiny = { ...pair, rows: cents, ...pairTotals(cents) }
    expect(tiny.shortItems).toBe(1)
    expect(missingLine({ list: 29, stores: [{ id: "gl", name: "Glendale", open: false, pair: tiny }] }, "gl").answer).toBe("None short of 2 compared")
  })

  it("trim can come off a measured item or fresh produce, and nothing else", () => {
    expect(trimApplies(true, "Beverages")).toBe(true)
    expect(trimApplies(false, "Produce")).toBe(true)
    expect(trimApplies(false, " produce ")).toBe(true)
    expect(trimApplies(false, "Beverages")).toBe(false)
    expect(trimApplies(false, null)).toBe(false)
  })

  it("says the expected amount is after trim when trim was measured and taken off", () => {
    const tomato = { ...row("Tomatoes", 37.26, 30, 12), unit: "lb", trim: { state: "measured" as const, qty: 13.74 } }
    expect(rowWorking(tomato)).toBe("expected 37 lb after trim, found 30 lb")
    expect(rowWorking({ ...tomato, trim: { state: "measured", qty: 0 } })).toBe("expected 37 lb, found 30 lb")
  })
})

describe("whether a store's order list can be trusted", () => {
  const board: Pick<OrderBoard, "list" | "today"> = { list: 29, today: "2026-12-07" }
  const store = (over: Partial<OrderStore>): OrderStore => ({ id: "s", name: "Store", vendors: [], lines: 0, dollars: null, covered: 0, neverEntered: [], unsized: [], belowZero: [], open: false, from: null, ...over })

  it("trusts a store that finished today with every item, whatever else the recipes use", () => {
    const hollywood = store({ name: "Hollywood", lines: 5, from: { at: "2026-12-07T17:41:00Z", entered: 29 } })
    expect(orderDoubt(board, hollywood)).toBe(false)
    expect(orderDoubtSay({ ...board }, hollywood)).toBeNull()
  })

  it("does not trust one ordering from an old inventory with part of the list, with lines or without", () => {
    const vanNuys = store({ name: "Van Nuys", lines: 2, from: { at: "2026-11-09T07:59:00Z", entered: 9 }, neverEntered: ["Fries", "Potato rolls"] })
    expect(orderDoubt(board, vanNuys)).toBe(true)
    expect(orderDoubtSay(board, vanNuys)).toBe("Its last finished inventory is Sun Nov 8, 9 of 29 items. 2 of the 29 items have never been on a finished inventory there.")
    expect(orderDoubt(board, store({ from: null }))).toBe(true)
    expect(orderDoubt(board, store({ from: { at: "2026-11-27T22:39:00Z", entered: 29 } }))).toBe(true)
    expect(orderDoubt(board, store({ from: { at: "2026-12-02T22:39:00Z", entered: 29 } }))).toBe(false)
  })

  it("is the same test on the home line", () => {
    const stores = [
      store({ id: "gl", name: "Glendale", open: true, from: { at: "2026-11-09T07:59:00Z", entered: 7 } }),
      store({ id: "hw", name: "Hollywood", lines: 5, dollars: 1028, from: { at: "2026-12-07T17:41:00Z", entered: 29 } }),
    ]
    expect(orderLine({ ...board, stores }, "all")).toEqual({ answer: "5 items · $1,028", sub: "Glendale can't tell until it's finished", sure: "sure" })
    expect(orderLine({ ...board, stores }, "hw")).toMatchObject({ sub: "From its latest inventory", sure: "sure" })
    // One statement, not "Nothing to order" beside a "can't tell" tag.
    expect(orderLine({ ...board, stores }, "gl")).toEqual({ answer: "Can't tell until it's finished", sub: "Its last finished inventory is Sun Nov 8, 7 of 29 items", sure: "sure" })
  })

  it("gives a vendor no day to order by: today, or how long its first line lasts", () => {
    const row = (urgent: boolean, daysLeft: number | null) => ({ urgent, daysLeft }) as never
    expect(vendorWhen({ vendor: "Sysco", lead: "", leadDays: 3, leadSet: false, rows: [row(true, 0), row(false, 3.5)], dollars: 0, unpriced: 0 })).toEqual({ words: "Order today", urgent: true })
    expect(vendorWhen({ vendor: "IFS", lead: "", leadDays: 3, leadSet: false, rows: [row(false, 5.9), row(false, 9)], dollars: 0, unpriced: 0 })).toEqual({ words: "5 days left", urgent: false })
    expect(vendorWhen({ vendor: "IFS", lead: "", leadDays: 3, leadSet: false, rows: [row(false, 5.9)], dollars: 0, unpriced: 0 }).words).not.toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Dec|by)\b/)
  })
})

describe("the texts", () => {
  it("say the same thing in both languages", () => {
    expect(finishText("https://x.test/a")).toEqual({
      en: "Your inventory is entered. Tap Finish to send it: https://x.test/a",
      es: "Su inventario ya está anotado. Toque Terminar para enviarlo: https://x.test/a",
    })
  })

  it("for two stores, one message that names each store beside its own link", () => {
    const text = finishTextMany([{ name: "Glendale", crewLink: "https://x.test/gl" }, { name: "Van Nuys", crewLink: "https://x.test/vn" }])
    expect(text).toBe([
      "Your inventory is entered. Tap Finish to send it.", "Glendale: https://x.test/gl", "Van Nuys: https://x.test/vn", "",
      "Su inventario ya está anotado. Toque Terminar para enviarlo.", "Glendale: https://x.test/gl", "Van Nuys: https://x.test/vn",
    ].join("\n"))
  })
})

describe("the Save button of the waste sheet", () => {
  it("names the store, and with no store picked saves nothing and says so", () => {
    expect(saveSay(null, "Fries", "Went bad", 2, "lb")).toBe("Pick a store first")
    expect(saveSay("Hollywood", null, null, 1, null)).toBe("Pick what was thrown out · Hollywood")
    expect(saveSay("Hollywood", "Fries", null, 1, "lb")).toBe("Pick why · Hollywood · Fries")
    expect(saveSay("Hollywood", "Fries", "Went bad", 0, "lb")).toBe("Say how much · Hollywood · Fries")
    expect(saveSay("Hollywood", "Fries", "Went bad", 2, "lb")).toBe("Save · Hollywood · Fries, went bad, 2 lb")
  })
})
