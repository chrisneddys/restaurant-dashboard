import type { DraftRow, DraftVendor } from "@/lib/counter/adapters/draft-orders"
import type { WasteEntry } from "@/lib/counter/adapters/count"
import { pairTotals, type MissingBoard, type MissingRow, type OrderBoard, type WasteBoard, type WeekBoard, type WeekStore } from "@/lib/counter/inventory-home"

/**
 * Fixture boards for Inventory's home list and the five screens it opens,
 * for the word test (`inventory-words.test.tsx`) and the screen tests. Each
 * state at least once: an inventory finished, entered and not sent, not
 * started, late; a store with a figure and one without; waste logged and
 * never logged; an item with no price, no case size, no photo.
 */
export const GL = "s_gl"
export const HW = "s_hw"
export const VN = "s_vn"

const week = (id: string, name: string, over: Partial<WeekStore>): WeekStore => ({
  id, name, state: "none", entered: 0, at: null, by: null, last: null, crewLink: `https://example.test/checks/${id}/inventory`, ...over,
})

export function weekBoard(kind: "mixed" | "all done" | "none started" | "sunday" | "part entered" = "mixed"): WeekBoard {
  const base = { list: 29, today: "2026-12-07", todaySay: "Mon Dec 7", weekday: kind === "sunday" ? 6 : 0 }
  if (kind === "all done") {
    return { ...base, stores: [GL, HW, VN].map((id, i) => week(id, ["Glendale", "Hollywood", "Van Nuys"][i], { state: "finished", entered: 29, at: "2026-12-07T17:41:00Z", by: "Chris" })) }
  }
  if (kind === "none started") {
    return { ...base, stores: [week(GL, "Glendale", {}), week(HW, "Hollywood", { last: { at: "2026-11-27T22:39:00Z", entered: 28 } }), week(VN, "Van Nuys", { crewLink: null })] }
  }
  return {
    ...base,
    stores: [
      week(GL, "Glendale", { state: "open", entered: kind === "part entered" ? 12 : 29, at: "2026-12-07T04:53:00Z", last: { at: "2026-11-09T07:59:00Z", entered: 7 } }),
      week(HW, "Hollywood", { state: "finished", entered: 29, at: "2026-12-07T17:41:00Z", by: "Chris Karimian", last: { at: "2026-11-27T22:39:00Z", entered: 28 } }),
      week(VN, "Van Nuys", kind === "part entered" ? {} : { state: "open", entered: 29, at: "2026-12-07T10:43:00Z", last: { at: "2026-11-09T07:59:00Z", entered: 9 } }),
    ],
  }
}

const row = (id: string, name: string, over: Partial<DraftRow> = {}): DraftRow => ({
  id, name, rawName: name.toLowerCase(), hasPhoto: false, unit: "each", onHand: "40 each", perDay: "60 each", basis: "recent sales × recipes", when: "Order today", urgent: true, sendIn: 0, startDay: "2026-12-07", spare: 1.5,
  order: "6 cases", caseNote: "1 case = 27 each", needCaseSize: false, how: "Use 300 each over 5 days", dollars: 168, partial: false,
  counted: "Inventory done today", stale: false, cases: 6, buy: { one: "case", noun: "cases" }, orderQty: 162, per: 27, eachDollars: 28, daysLeft: 0.4, ...over,
})

const vendor = (name: string, rows: DraftRow[]): DraftVendor => ({
  vendor: name, lead: "Arrives in about 2 days", leadDays: 3, leadSet: false, rows, dollars: rows.reduce((t, r) => t + (r.dollars ?? 0), 0), unpriced: rows.filter((r) => r.dollars === null).length,
})

export function orderBoard(kind: "mixed" | "nothing" = "mixed"): OrderBoard {
  const empty = { vendors: [], lines: 0, dollars: null, covered: 7 }
  const glendale = {
    id: GL, name: "Glendale", ...empty, open: true, from: { at: "2026-11-09T07:59:00Z", entered: 7 },
    neverEntered: ["20 oz cups", "Napkins"], unsized: [], belowZero: ["Fries", "Mexican Coke"],
  }
  if (kind === "nothing") {
    return { list: 29, today: "2026-12-07", stores: [glendale, { id: HW, name: "Hollywood", ...empty, open: false, from: { at: "2026-12-07T17:41:00Z", entered: 29 }, neverEntered: [], unsized: [], belowZero: [] }] }
  }
  const sysco = vendor("Sysco", [
    row("i_cups", "20 oz cups", { daysLeft: 0, cases: 1, order: "1 case", dollars: 28 }),
    row("i_fries", "Fries", { urgent: false, sendIn: 3, when: "Order by Thu Dec 10", daysLeft: 3.5 }),
    row("i_oil", "Fry oil", { dollars: null, eachDollars: null, cases: null, needCaseSize: true, order: "40 lb", unit: "lb", buy: { one: "lb", noun: "lb" }, orderQty: 40, daysLeft: null }),
  ])
  const ifs = vendor("Individual FoodService", [row("i_water", "Water", { urgent: false, sendIn: 2, when: "Order by Wed Dec 9", daysLeft: 5.9, cases: 1, dollars: 8, eachDollars: 8 })])
  return {
    list: 29,
    today: "2026-12-07",
    stores: [
      glendale,
      { id: HW, name: "Hollywood", vendors: [sysco, ifs], lines: 4, dollars: 204, covered: 13, open: false, from: { at: "2026-12-07T17:41:00Z", entered: 29 }, neverEntered: [], unsized: [], belowZero: [] },
      { id: VN, name: "Van Nuys", vendors: [vendor("No invoice at this store yet", [row("i_fanta", "Mexican Fanta")])], lines: 1, dollars: 168, covered: 7, open: false, from: null, neverEntered: ["Fries"], unsized: [], belowZero: [] },
    ],
  }
}

/**
 * A Not accounted for row from what the screens before the flow drew; the
 * flow's own figures are made up to add up to it: what sold, nothing came in,
 * trim not measured, nothing logged.
 */
export function missingRow(r: Pick<MissingRow, "ingredientId" | "name" | "rawName" | "unit" | "expected" | "found" | "dollars" | "linked" | "untold"> & Partial<MissingRow>): MissingRow {
  const sold = r.linked ? 10 : 0
  return {
    hasPhoto: false,
    start: (r.expected ?? r.found) + sold, cameIn: 0, rough: false, sold, trim: { state: "not_measured" }, trimApplies: false, thrownOut: 0, otherLogged: 0,
    withinSpread: null, spread: null, trimNote: null, enough: null, ...r,
  }
}

export function missingBoard(kind: "one store" | "none" | "two stores" = "one store"): MissingBoard {
  const sums = {
    fromAt: "2026-11-27T22:39:00Z", toAt: "2026-12-07T17:41:00Z", wasteEntries: 0,
    rows: [
      missingRow({ ingredientId: "i_cups", name: "House sauce cups 1.5 oz", rawName: "chris & eddy's house sauce cup 1.5 oz", unit: "each", expected: 2886, found: 2160, dollars: 487, linked: true, untold: false }),
      missingRow({ ingredientId: "i_oil", name: "Fry oil", rawName: "fry oil", unit: "lb", expected: 245, found: 70, dollars: 214.25, linked: false, untold: false }),
      missingRow({ ingredientId: "i_sprite", name: "Sprite syrup", rawName: "syrup sprite", unit: "gal", expected: 4.59, found: 0, dollars: 114.6, linked: true, untold: false }),
      missingRow({ ingredientId: "i_beef", name: "Ground beef", rawName: "ground beef", unit: "lb", expected: 80, found: 420, dollars: -1468.1, linked: true, untold: false }),
      missingRow({ ingredientId: "i_paper", name: "Patty paper", rawName: "patty paper", unit: "each", expected: 10, found: 4, dollars: null, linked: true, untold: false }),
      // More was used than the app knows came in: no sum to do, so it is in neither figure.
      missingRow({ ingredientId: "i_lids", name: "20 oz lids", rawName: "20 oz lids", unit: "each", expected: -1303, found: 900, dollars: -220, linked: true, untold: true }),
    ],
  }
  const pair = { ...sums, ...pairTotals(sums.rows) }
  const none = { id: GL, name: "Glendale", open: true, pair: null }
  if (kind === "none") return { list: 29, stores: [none, { id: VN, name: "Van Nuys", open: false, pair: null }] }
  return {
    list: 29,
    stores: [
      none,
      { id: HW, name: "Hollywood", open: false, pair },
      kind === "two stores"
        ? { id: VN, name: "Van Nuys", open: false, pair: { ...pair, shortDollars: null, shortItems: 0, extraDollars: 0, leftOut: 0, wasteEntries: 2, compared: 29, rows: [] } }
        : { id: VN, name: "Van Nuys", open: true, pair: null },
    ],
  }
}

const entry = (id: string, name: string, storeId: string, reasonId: string, reason: string, dollars: number | null, at: string): WasteEntry => ({
  id, ingredientId: `i_${name.toLowerCase().replace(/\W+/g, "_")}`, name, rawName: name.toLowerCase(), hasPhoto: false, amount: "2 lb", reason, reasonId, when: "Tue 4:10 PM", at, storeId, dollars, note: id === "w1" ? "Fell off the rack" : null,
})

export function wasteBoard(kind: "never" | "quiet week" | "logged" | "no list" = "never"): WasteBoard {
  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"]
  const stores = [{ id: GL, name: "Glendale", sales: null }, { id: HW, name: "Hollywood", sales: kind === "logged" ? 42000 : null }, { id: VN, name: "Van Nuys", sales: null }]
  const items = kind === "no list" ? [] : [
    { ingredientId: "i_fries", name: "Fries", rawName: "fries", unit: "lb", cost: 1.1, layers: [{ label: "lb", qty: 1, of: "lb", per: 1 }, { label: "Cases", qty: 27, of: "lb", per: 27 }] },
    { ingredientId: "i_beef", name: "Ground beef", rawName: "ground beef", unit: "lb", cost: null, layers: [{ label: "lb", qty: 1, of: "lb", per: 1 }] },
    ...["Lettuce", "Tomatoes", "Onions", "Butter", "Pickle chips", "Napkins", "Water", "Fry oil"].map((name, i) => ({
      ingredientId: `i_x${i}`, name, rawName: name.toLowerCase(), unit: "each", cost: 0.5, layers: [{ label: "each", qty: 1, of: "each", per: 1 }],
    })),
  ]
  const list = kind === "logged"
    ? [
        entry("w1", "Lettuce", HW, "EXPIRY", "Went bad", 94, "2026-12-06T20:00:00Z"),
        entry("w2", "Fries", HW, "DROPPED", "Dropped", 71, "2026-12-05T20:00:00Z"),
        entry("w3", "Ground beef", HW, "BURNT", "Burnt", null, "2026-12-05T21:00:00Z"),
        entry("w4", "Tomatoes", HW, "REMAKE", "Remake", 12, "2026-12-04T20:00:00Z"),
        entry("w5", "Onions", HW, "DAMAGE", "Damaged", 9, "2026-12-03T20:00:00Z"),
        entry("w6", "Butter", HW, "OTHER", "Other", 4, "2026-12-02T20:00:00Z"),
      ]
    : []
  return { ever: kind !== "never" && kind !== "no list", days, stores, list, items }
}
