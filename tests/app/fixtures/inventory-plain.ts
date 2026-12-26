/**
 * Inventory made plain, as the adapter hands it to the page: three stores,
 * Hollywood's last week with one item of each kind, and what opens lazily
 * (an item's weeks, Past weeks, one sheet). Figures are in the item's unit.
 */
import type { ItemDetail, PlainRow, PlainWeek, Sheet } from "@/lib/counter/adapters/inventory-plain"
import type { BoardCell } from "@/lib/counter/inventory-board"
import type { LiveView, ThisWeek } from "@/lib/counter/this-week"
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
  row("i_lettuce", "Lettuce", null, figs({ tag: "cant", reason: "Lettuce has no size yet. Add one in Items & sizes.", start: null, bought: null, had: null, sold: null, left: null, missing: null })),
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

/**
 * This week, opened on the week ending Dec 13: Glendale was not counted,
 * Hollywood is judged, and it was Van Nuys' first. The week before has
 * Hollywood only; this one is being entered at Glendale.
 */
export function thisWeek(week: PlainWeek = plainWeek()): ThisWeek {
  const none: BoardCell = { kind: "none" }
  const judged = (countId: string, who: WhoDid, tally: PlainWeek["tally"]): BoardCell => ({ kind: "done", countId, who, tally })
  const weekOf = (key: string, end: string, cells: Record<string, BoardCell>, current = false) => ({ key, end, endLong: `Sun ${end}`, current, cells, look: [] as ThisWeek["weeks"][number]["look"] })
  const last = weekOf("2026-12-07", "Dec 13", { [GL.id]: none, [HW.id]: judged(week.countId, MARIA, week.tally), [VN.id]: { kind: "first", countId: "c_vn_1", who: JOSE } })
  last.look = [{ id: "i_buns", name: "Burger buns", rawName: "Burger buns", hasPhoto: false, storeId: HW.id, amount: "80 buns", dollars: 40 }]
  return {
    stores: STORES.map((s) => ({ ...s, crewLink: s === VN ? null : `https://app/checks/${s.id}?inventory` })),
    weeks: [
      weekOf("2026-11-30", "Dec 6", { [GL.id]: none, [HW.id]: judged("c_hw_1", JOSE, tallyOf([ROWS[0].before!])), [VN.id]: none }),
      last,
      weekOf("2026-12-14", "Dec 20", {
        [GL.id]: { kind: "open", countId: "c_gl_open", done: 14, total: 33, by: "Dana Kim", startedAt: "2026-12-17T19:44:00Z" },
        [HW.id]: { kind: "open", countId: null, done: 0, total: 33, by: null, startedAt: null },
        [VN.id]: { kind: "open", countId: null, done: 0, total: 33, by: null, startedAt: null },
      }, true),
    ],
    list: 33,
    open: "2026-12-07",
    store: HW.id,
    rows: { [HW.id]: week },
  }
}

export const live = (state: LiveView["state"] = "open"): LiveView => ({
  state, by: "Dana Kim", startedAt: "2026-12-17T19:44:00Z", done: 14, total: 33,
  places: [{ id: "freezer", label: "Freezer", done: 4, of: 4 }, { id: "fridge", label: "Fridge", done: 10, of: 12 }, { id: "drinks", label: "Drinks", done: 0, of: 17 }],
  recent: [{ id: "i_buns", name: "Burger buns", rawName: "Burger buns", hasPhoto: false, typed: "5 cases + 7 packs", at: "2026-12-17T20:20:00Z" }],
  until: "Wed Dec 23",
  now: "2026-12-17T20:24:00Z",
})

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

export function sheet(): Sheet {
  return {
    who: MARIA,
    first: false,
    rows: [
      { id: "i_buns", name: "Burger buns", rawName: "Burger buns", hasPhoto: false, place: "dry", typed: "2 cases + 4 loose buns", comesTo: "100 buns", before: "120 buns", hadBefore: true, change: "20 buns less" },
      { id: "i_lettuce", name: "Lettuce", rawName: "packer lettuce boston hydroponic", hasPhoto: false, place: "fridge", typed: "3 heads", comesTo: null, before: null, hadBefore: false, change: null },
    ],
  }
}

/** Two things crew wrote they need: one on the inventory list, one not. */
export const crewSupplies = (): import("@/lib/checks/supply-words").SupplyRow[] => [
  { alertId: "al_1", storeId: "s_vn", store: "Van Nuys", ingredientId: "i_lettuce", name: "Lettuce", rawName: "packer lettuce boston hydroponic", hasPhoto: false, level: "out", by: "Jose R.", quote: "ya no hay lechuga", when: "Thu Dec 24, 3:12 pm" },
  { alertId: "al_2", storeId: "s_hw", store: "Hollywood", ingredientId: null, name: "Dish soap", rawName: "Dish soap", hasPhoto: false, level: "low", by: "Ana M.", quote: "almost out of dish soap", when: "Thu Dec 24, 1:40 pm" },
]
