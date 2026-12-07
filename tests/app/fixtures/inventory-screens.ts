import { COUNT_AREAS } from "@/lib/counter/count-layers"
import { SHELF_STATES, SHELF_STATE_LABEL, type ShelfState } from "@/lib/counter/shelf-state"
import type { ShelfData, ShelfLine, StoreShelf, SwitcherData } from "@/lib/counter/adapters/inventory-shelf"
import type { ReportView } from "@/lib/counter/adapters/inventory-report"
import type { GapRow, ReportData, SetupData } from "@/lib/counter/adapters/count"
import type { DraftData } from "@/lib/counter/adapters/draft-orders"
import type { WasteView } from "@/lib/counter/adapters/inventory-waste"
import type { ItemView } from "@/lib/counter/adapters/inventory-item"

/**
 * Fixture data for every Inventory screen, for the word test
 * (`inventory-words.test.tsx`). The sentences an adapter writes are written
 * here the way the adapter writes them, each state at least once, so a screen
 * is drawn down its branches: a fresh inventory, an old one, none, a box with
 * no size, an item with no price.
 */

const HW = { id: "s_hw", name: "Hollywood" }
const GL = { id: "s_gl", name: "Glendale" }

export const switcher: SwitcherData = { stores: [{ ...GL, toOrder: null }, { ...HW, toOrder: 2 }], total: 2 }

const line = (id: string, name: string, area: string, state: ShelfState, over: Partial<ShelfLine> = {}): ShelfLine => ({
  id, ingredientId: `i_${id}`, name, area, state, stateText: SHELF_STATE_LABEL[state],
  typed: "2 Cases + 1 Bags", amount: "76 lb", dollars: 120, notValued: null, notValuedWhy: null, belowZero: false, from: null,
  daysLeft: 4, orderAt: 2, runsOut: "Thu", order: "3 cases", when: "today", vendor: "Sysco", note: null,
  last: { day: "Sat 21 Nov", typed: "3 Cases" }, ...over,
})

const LINES: ShelfLine[] = [
  line("beef", "Ground beef", "fridge", "order_now"),
  line("rolls", "Potato rolls", "frozen", "out", { typed: "0", amount: "0 each", dollars: 0, daysLeft: 0, note: "Everything on the inventory has been logged off since. No draft: no case size" }),
  line("fries", "Fries", "frozen", "order_soon", { from: "Sat 21 Nov", note: "Read from the Sat 21 Nov inventory" }),
  line("sauce", "House sauce", "fridge", "ok"),
  line("cups", "20 oz cups", "packaging", "in_stock", { daysLeft: null, orderAt: null, runsOut: null, order: null, when: null }),
  line("cheese", "American cheese", "fridge", "cant_tell", { amount: null, dollars: null, notValued: "This inventory had a box with no size. Do it again", notValuedWhy: "size", note: "The latest inventory has a box with no size yet" }),
  line("pickles", "Pickle chips", "fridge", "cant_tell", { dollars: null, notValued: "No price on file yet", notValuedWhy: "price", belowZero: true, note: "On hand reads below zero since the inventory. A delivery may not be invoiced yet. Do it again" }),
  line("paper", "Patty paper", "packaging", "not_counted", { typed: null, amount: null, dollars: null, notValued: "Never on a finished inventory", notValuedWhy: "boxes", last: null, daysLeft: null, orderAt: null, runsOut: null, order: null, when: null, note: "Not on this inventory: added or changed since" }),
]

const counts = (lines: ShelfLine[]) => Object.fromEntries(SHELF_STATES.map((s) => [s, lines.filter((l) => l.state === s).length])) as Record<ShelfState, number>

const shelfOf = (store: { id: string; name: string }, lines: ShelfLine[], over: Partial<StoreShelf> = {}): StoreShelf => ({
  ...store,
  lastCount: { day: "Fri 27 Nov", ago: "5 days ago", stale: false, older: 1 },
  skip: false,
  openCount: null,
  lines,
  toOrder: 2,
  counts: counts(lines),
  coverage: { lines: lines.length, counted: lines.length - 1, valued: lines.length - 3, notValued: 2, notCounted: 1, dollars: 480 },
  soonTitle: "Order by Thu",
  draftVendors: 2,
  missing: { from: "Sat 21 Nov", to: "Fri 27 Nov", items: 5, unpriced: 1, missingDollars: 84 },
  waste: { dollars: 12, entries: 2, unpriced: 0 },
  ...over,
})

export function shelf(view: "s_hw" | "s_gl" | "all"): ShelfData {
  const hw = shelfOf(HW, LINES)
  const gl = shelfOf(GL, [], {
    lastCount: null, skip: true, toOrder: null, missing: null, waste: { dollars: null, entries: 0, unpriced: 0 },
    coverage: { lines: 0, counted: 0, valued: 0, notValued: 0, notCounted: 0, dollars: null },
  })
  const old = shelfOf({ id: "s_vn", name: "Van Nuys" }, LINES.slice(0, 3), { lastCount: { day: "Mon 9 Nov", ago: "23 days ago", stale: true, older: 0 }, openCount: 4 })
  return {
    ...switcher,
    view,
    shelves: view === "all" ? [gl, hw, old] : view === "s_hw" ? [hw] : [gl],
    areas: COUNT_AREAS.map((a) => ({ id: a.id, label: a.label })),
    barDays: 7,
    countedSay: "Recent inventory: Hollywood (Fri 27 Nov). Old inventory: Van Nuys (Mon 9 Nov). No inventory yet: Glendale.",
  }
}

const gapRow = (id: string, name: string, over: Partial<GapRow> = {}): GapRow => ({
  ingredientId: `i_${id}`, name, unit: "lb", last: 80, delivered: 160, used: 150, waste: 2, should: 88, counted: 70, missing: 18, missingDollars: 63,
  thrown: 2, thrownDollars: 7, theft: 0, returned: 0, other: 0, wasteDollars: 7, theftDollars: 0, returnDollars: 0, otherDollars: 0, partial: false, ...over,
})

const ROWS: GapRow[] = [
  gapRow("beef", "Ground beef"),
  gapRow("rolls", "Potato rolls", { unit: "each", should: 400, counted: 404, missing: -4, missingDollars: -1.4 }),
  gapRow("fries", "Fries", { should: 90, counted: 89, missing: 1, missingDollars: 1, partial: true }),
  gapRow("pickles", "Pickle chips", { unit: "chip", missing: 40, missingDollars: null }),
  gapRow("cups", "20 oz cups", { unit: "each", should: 100, counted: 160, missing: -60, missingDollars: null }),
]

function reportData(kind: "compared" | "one" | "none"): ReportData {
  const base: ReportData = {
    stores: [GL, HW], store: kind === "compared" ? HW : GL, counts: [], current: null, previous: null, rows: [],
    missingDollars: 0, extraDollars: 0, extraUnpriced: 0, wasteDollars: 0, theftDollars: 0, returnDollars: 0, otherDollars: 0, wasteEntries: 0,
    thrownDollars: 0, thrownEntries: 0, thrownUnpriced: 0, apart: [], offReportEntries: 0, offReportDollars: 0, offReportUnpriced: 0,
    orders: [], headline: null, coverage: null, before: null,
  }
  if (kind === "none") return base
  if (kind === "one") return { ...base, counts: [{ id: "c1", label: "Fri 27 Nov" }], current: { id: "c1", label: "Fri 27 Nov" } }
  return {
    ...base,
    counts: [{ id: "c3", label: "Fri 27 Nov" }, { id: "c2", label: "Sat 21 Nov" }, { id: "c1", label: "Sat 14 Nov" }],
    current: { id: "c3", label: "Fri 27 Nov" },
    previous: { label: "Sat 21 Nov" },
    rows: ROWS,
    missingDollars: 64, extraDollars: 1.4, extraUnpriced: 1, wasteDollars: 14, thrownDollars: 14, thrownEntries: 3, thrownUnpriced: 1, wasteEntries: 3,
    apart: [{ id: "shrink", label: "Theft", entries: 1, unpriced: 1, dollars: null }, { id: "return", label: "Sent back", entries: 1, unpriced: 0, dollars: 9 }],
    offReportEntries: 2, offReportDollars: 5, offReportUnpriced: 1,
    orders: [{ ingredientId: "i_beef", name: "Ground beef", vendor: "Premier Meats", orders: 8, usually: "Mon, Thu", amount: "6 cases", last: "Fri 27 Nov", every: "every 3 days" }],
    headline: { items: 5, unpriced: 2, missingDollars: 64 },
    coverage: { lines: 8, compared: 5, noSize: 1, notOnThis: 1, notOnLast: 1 },
    before: { from: "Sat 14 Nov", to: "Sat 21 Nov", headline: { items: 4, unpriced: 1, missingDollars: 40 }, change: { kind: "more", dollars: 24, items: 4, sameItems: false } },
  }
}

export function report(kind: "compared" | "one" | "none" | "all"): ReportView {
  if (kind !== "all") return { view: kind === "compared" ? HW.id : GL.id, one: reportData(kind), byStore: [], total: { dollars: null, stores: 0 } }
  return {
    view: "all",
    one: null,
    byStore: [
      { ...GL, gap: null },
      { ...HW, gap: { from: "Sat 21 Nov", to: "Fri 27 Nov", items: 5, unpriced: 2, missingDollars: 64 } },
      { id: "s_vn", name: "Van Nuys", gap: { from: "Mon 2 Nov", to: "Mon 9 Nov", items: 3, unpriced: 3, missingDollars: null } },
    ],
    total: { dollars: 64, stores: 1 },
  }
}

export function draft(kind: "draft" | "empty"): DraftData {
  const stores = [{ ...GL, skip: true }, { ...HW, skip: false }]
  if (kind === "empty") {
    return { stores, store: stores[0], coverDays: 7, vendors: [], covered: 0, notCounted: ["Ground beef", "Potato rolls"], belowZero: [], stock: [] }
  }
  return {
    stores,
    store: stores[1],
    coverDays: 5,
    vendors: [{
      vendor: "Sysco", lead: "Order by 2 pm for tomorrow", dollars: 310, unpriced: 1,
      rows: [
        { id: "i_fries", name: "Fries", unit: "lb", onHand: "40 lb", perDay: "60 lb a day", basis: "last 14 days", when: "today", urgent: true, order: "6 cases", caseNote: "27 lb a case", needCaseSize: false, how: "Covers 5 days", dollars: 168, partial: true, counted: "Inventory done 5 days ago", stale: false },
        { id: "i_rolls", name: "Potato rolls", unit: "each", onHand: "0", perDay: "470 a day", basis: "last 14 days", when: "today", urgent: true, order: "33 cases", caseNote: null, needCaseSize: true, how: "Covers 5 days", dollars: null, partial: false, counted: "Inventory done 23 days ago", stale: true },
      ],
    }],
    covered: 4,
    notCounted: ["Patty paper"],
    belowZero: ["Pickle chips"],
    stock: [
      { id: "i_beef", name: "Ground beef", onHand: "76 lb", perDay: "98 lb a day", daysLeft: 0.8, orderAt: 2, runsOut: "Thu", status: "now", statusText: "Order now", counted: "Inventory done 5 days ago", stale: false },
      { id: "i_sauce", name: "House sauce", onHand: "12 bags", perDay: "1 bag a day", daysLeft: 12, orderAt: 3, runsOut: "in 12 days", status: "ok", statusText: "OK", counted: "Inventory done 23 days ago", stale: true },
      { id: "i_paper", name: "Patty paper", onHand: "Not on an inventory", perDay: "No recipe uses it", daysLeft: null, orderAt: null, runsOut: "Can't tell", status: "unknown", statusText: "Never on an inventory", counted: "Not on an inventory", stale: false },
    ],
  }
}

export function waste(kind: "one" | "all" | "nolist"): WasteView {
  const week = {
    entries: 3, valued: 2, unpriced: 1, dollars: 21,
    reasons: [{ id: "dropped", label: "Dropped", entries: 2, unpriced: 0, dollars: 21 }, { id: "expiry", label: "Went bad", entries: 1, unpriced: 1, dollars: null }],
  }
  const entry = (id: string, name: string, dollars: number | null) => ({ id, name, amount: "2 lb", reason: "Dropped", when: "Tue 1 Dec, 4:10 pm", dollars, note: id === "w1" ? "Fell off the rack" : null })
  const byStore = [{ ...GL, entries: 0, unpriced: 0, dollars: null }, { ...HW, entries: 3, unpriced: 1, dollars: 21 }]
  if (kind === "all") return { view: "all", one: null, byStore, all: { ...week, storesLogged: 1 } }
  return {
    view: HW.id,
    byStore,
    all: { ...week, storesLogged: 1 },
    one: {
      stores: [GL, HW],
      store: HW,
      items: kind === "nolist" ? [] : [{ ingredientId: "i_beef", name: "Ground beef", unit: "lb", cost: 3.76, layers: [{ label: "Cases", qty: 80, of: "lb", per: 80 }, { label: "Chubs", qty: 0, of: "lb", per: 0, unsized: true }] }],
      recent: [entry("w1", "Ground beef", 7.5), entry("w2", "Pickle chips", null)],
      week,
      before: { entries: 1, valued: 1, unpriced: 0, dollars: 9 },
      change: { kind: "more", dollars: 12 } as never,
      apart: [{ id: "shrink", label: "Theft", entries: 1, unpriced: 1, dollars: null }],
      logged: [entry("w1", "Ground beef", 7.5), entry("w2", "Pickle chips", null)],
    },
  }
}

export function item(kind: "one" | "blank" | "all" | "gone"): ItemView {
  const base: ItemView = {
    ...switcher,
    view: kind === "all" || kind === "gone" ? "all" : kind === "one" ? HW.id : GL.id,
    item: kind === "gone" ? null : { id: "i_beef", name: "Ground beef", fullName: "ground beef fine grnd 73/27 creekstone", unit: "lb", areas: "Refrigeration" },
    one: null,
    byStore: [
      { ...GL, qty: null, amount: null, typed: null, day: null, state: "not_counted", stateText: SHELF_STATE_LABEL.not_counted, why: "not_counted", skip: true },
      { ...HW, qty: 76, amount: "76 lb", typed: "2 Cases + 1 Bags", day: "Fri 27 Nov", state: "order_now", stateText: SHELF_STATE_LABEL.order_now, why: null, skip: false },
      { id: "s_vn", name: "Van Nuys", qty: null, amount: null, typed: "3 Chubs", day: "Mon 9 Nov", state: "cant_tell", stateText: SHELF_STATE_LABEL.cant_tell, why: "no_size", skip: false },
    ],
    across: kind === "all" ? { amount: "76 lb", stores: 1 } : null,
    barDays: 7,
  }
  if (kind === "one") {
    base.one = {
      store: HW, lines: [LINES[0], { ...LINES[5], ingredientId: "i_beef", from: "Sat 21 Nov" }], counted: "Fri 27 Nov", skip: true, amount: "76 lb", worth: 285, perDay: "98 lb a day",
      sizes: ["1 Cases = 80 lb", "Chubs: no size yet"],
      gap: { from: "Sat 21 Nov", to: "Fri 27 Nov", row: gapRow("beef", "Ground beef"), verdict: "short" },
      gapWhy: null,
      ordering: { ingredientId: "i_beef", name: "Ground beef", vendor: "Premier Meats", orders: 8, usually: "Mon, Thu", amount: "6 cases", last: "Fri 27 Nov", every: "every 3 days" },
    }
  }
  if (kind === "blank") {
    base.one = { store: GL, lines: [LINES[7]], counted: null, skip: true, amount: null, worth: null, perDay: null, sizes: [], gap: null, gapWhy: "one_count", ordering: null }
  }
  return base
}

export function setup(withItems: boolean): SetupData {
  return {
    items: withItems
      ? [
          { id: "ci1", ingredientId: "i_beef", name: "ground beef fine grnd 73/27 creekstone", area: "fridge", unit: "lb", units: ["lb", "oz"], cost: 3.76, layers: [{ label: "Cases", qty: 80, of: "lb", per: 80 }, { label: "Chubs", qty: 0, of: "lb", per: 0, unsized: true }] },
          { id: "ci2", ingredientId: "i_rolls", name: "martins bread potato roll", area: "frozen", unit: "each", units: ["each"], cost: null, layers: [{ label: "Cases", qty: 9, of: "Bags", per: 72 }, { label: "Bags", qty: 8, of: "each", per: 8 }] },
        ]
      : [],
    options: [{ id: "i_fries", name: "lamb potato fry ss 1/4 stealth", unit: "lb", spend: 4200 }, { id: "i_oil", name: "sysco reliable shortening fry", unit: "lb", spend: 900 }],
  }
}
