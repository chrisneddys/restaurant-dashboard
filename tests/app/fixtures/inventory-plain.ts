/**
 * Inventory made plain, as the adapter hands it to the page: three stores,
 * Hollywood's last week with one item of each kind, and what opens lazily
 * (an item's weeks, Past weeks, one sheet). Figures are in the item's unit.
 */
import type { HomeCards, ItemDetail, PastWeek, PlainRow, PlainWeek, Sheet, StoreHead } from "@/lib/counter/adapters/inventory-plain"
import { barShares, tallyOf, type DisplayUnit, type PlainFigures, type WhoDid } from "@/lib/counter/inventory-plain"

export const GL = { id: "s_gl", name: "Glendale", accent: "var(--ct-store-1)" }
export const HW = { id: "s_hw", name: "Hollywood", accent: "var(--ct-store-2)" }
export const VN = { id: "s_vn", name: "Van Nuys", accent: "var(--ct-store-3)" }
export const STORES = [GL, HW, VN]

export const MARIA: WhoDid = { at: "2026-12-14T06:02:00Z", doneAt: "2026-12-14T06:02:00Z", by: "Maria", minutes: 34, late: false }
export const JOSE: WhoDid = { at: "2026-12-07T05:40:00Z", doneAt: "2026-12-07T05:40:00Z", by: "Jose", minutes: 41, late: true }

const BUNS: DisplayUnit = { noun: "buns", one: "bun", per: 1, whole: true }
const FRIES: DisplayUnit = { noun: "lb", one: "lb", per: 1, whole: false }
const COKE: DisplayUnit = { noun: "bottles", one: "bottle", per: 1, whole: true }

const figs = (f: Partial<PlainFigures> & Pick<PlainFigures, "tag">): PlainFigures => ({
  reason: null, start: 0, bought: 0, had: 0, sold: 0, left: 0, missing: 0, logged: 0, extra: null, dollars: null, rough: false, movedIn: 0, movedOut: 0, ...f,
})

const row = (id: string, name: string, unit: DisplayUnit | null, f: PlainFigures, before: PlainFigures | null = null): PlainRow => ({
  id, name, rawName: name, hasPhoto: false, unit, figs: f, before, bar: barShares(f), moves: [], since: [], boxes: null,
})

export const ROWS: PlainRow[] = [
  row("i_buns", "Burger buns", BUNS,
    figs({ tag: "missing", start: 120, bought: 480, had: 600, sold: 420, left: 100, missing: 80, dollars: 40 }),
    figs({ tag: "missing", start: 100, bought: 480, had: 580, sold: 430, left: 120, missing: 30, dollars: 15 })),
  row("i_fries", "Fries", FRIES, figs({ tag: "over", start: 60, bought: 200, had: 260, sold: 90, left: 165, missing: 5 })),
  row("i_coke", "Mexican Coke", COKE, figs({ tag: "ok", start: 24, bought: 48, had: 72, sold: 46, left: 25, missing: 1 })),
  row("i_lettuce", "Lettuce", null, figs({ tag: "cant", reason: "Lettuce has no size yet. Add one in Sizes and list.", start: null, bought: null, had: null, sold: null, left: null, missing: null })),
]

export function plainWeek(rows: PlainRow[] = ROWS): PlainWeek {
  return {
    store: "Hollywood",
    latest: true,
    countId: "c_hw_2",
    label: "Dec 7 to Dec 13",
    who: MARIA,
    rows,
    tally: tallyOf(rows.map((r) => r.figs)),
    before: { missing: 2, over: 0, ok: 1, cant: 1, missingALotDollars: 15, allMissingDollars: 15 },
    storeId: HW.id,
    lastLabel: "Nov 30 to Dec 6",
    endLabel: "Dec 13",
    others: [GL, VN],
    hints: [],
    // Hollywood's flow marks; Glendale's line up with them, Van Nuys has no inventory yet.
    plan: {
      own: ["2026-11-30T06:00:00.000Z", "2026-12-07T06:00:00.000Z", "2026-12-14T06:00:00.000Z"],
      end: 2,
      others: { [GL.id]: ["2026-11-30T05:00:00.000Z", "2026-12-07T05:00:00.000Z", "2026-12-14T05:00:00.000Z"], [VN.id]: [] },
    },
  }
}

export function storeHead(): StoreHead {
  return {
    store: HW,
    stores: STORES,
    week: { countId: "c_hw_2", label: "Dec 7 to Dec 13", who: MARIA, latest: true },
    older: "c_hw_1",
    newer: null,
    last: { ...MARIA, id: "c_hw_2", storeId: HW.id, flowAt: MARIA.at },
  }
}

export function homeCards(): HomeCards {
  const week = plainWeek()
  return {
    list: 29,
    stores: [
      { store: GL, last: null, week: null },
      {
        store: HW,
        last: { ...MARIA, id: "c_hw_2", storeId: HW.id, flowAt: MARIA.at },
        week: {
          countId: week.countId, label: week.label, tally: week.tally,
          look: week.rows.filter((r) => r.figs.tag === "missing" || r.figs.tag === "over").map((r) => ({ id: r.id, name: r.name, rawName: r.rawName, hasPhoto: false, tag: r.figs.tag })),
        },
      },
      {
        store: VN,
        last: { ...JOSE, id: "c_vn_2", storeId: VN.id, flowAt: JOSE.at },
        week: { countId: "c_vn_2", label: "Nov 30 to Dec 6", tally: { missing: 0, over: 0, ok: 3, cant: 0, missingALotDollars: null, allMissingDollars: null }, look: [] },
      },
    ],
  }
}

export function itemDetail(): ItemDetail {
  return {
    weeks: [
      { countId: "c_hw_2", label: "Dec 7 to Dec 13", by: "Maria", late: false, figs: ROWS[0].figs },
      { countId: "c_hw_1", label: "Nov 30 to Dec 6", by: "Jose", late: true, figs: ROWS[0].before! },
    ],
    others: [
      { store: GL, label: null, figs: null },
      { store: VN, label: "Nov 30 to Dec 6", figs: figs({ tag: "ok", start: 50, bought: 200, had: 250, sold: 190, left: 58, missing: 2 }) },
    ],
    typed: "2 cases + 4 loose buns",
    trimNote: null,
  }
}

export function pastWeeks(): PastWeek[] {
  return [
    { kind: "done", countId: "c_hw_2", label: "Dec 7 to Dec 13", weekEnding: "Sun Dec 13", who: MARIA, tally: { missing: 1, missingALotDollars: 40 } },
    { kind: "none", label: "Nov 30 to Dec 6" },
    { kind: "done", countId: "c_hw_1", label: "Nov 23 to Nov 29", weekEnding: "Sun Nov 29", who: JOSE, tally: { missing: 0, missingALotDollars: null } },
  ]
}

export function sheet(): Sheet {
  return {
    who: MARIA,
    rows: [
      { id: "i_buns", name: "Burger buns", typed: "2 cases + 4 loose buns", comesTo: "100 buns", before: "120 buns", change: "▼ 20" },
      { id: "i_lettuce", name: "Lettuce", typed: "3 heads", comesTo: null, before: null, change: null },
    ],
  }
}

/** Two things crew wrote they need: one on the inventory list, one not. */
export const crewSupplies = (): import("@/lib/checks/supply-words").SupplyRow[] => [
  { alertId: "al_1", storeId: "s_vn", store: "Van Nuys", ingredientId: "i_lettuce", name: "Lettuce", rawName: "packer lettuce boston hydroponic", hasPhoto: false, level: "out", by: "Jose R.", quote: "ya no hay lechuga", when: "Thu Dec 24, 3:12 pm" },
  { alertId: "al_2", storeId: "s_hw", store: "Hollywood", ingredientId: null, name: "Dish soap", rawName: "Dish soap", hasPhoto: false, level: "low", by: "Ana M.", quote: "almost out of dish soap", when: "Thu Dec 24, 1:40 pm" },
]
