import { barShares, tallyOf, type DisplayUnit, type PlainFigures, type Tally } from "@/lib/counter/inventory-plain"
import type { LatestBoard, PlainRow } from "@/lib/counter/adapters/inventory-plain"
import { countWeekFrom } from "@/lib/inventory/count-week"

/**
 * A sample board for the weekly inventory email: the week of Dec 7 to Dec 13
 * 2026 at three stores. Hollywood and Glendale did their inventory on Sunday
 * night; Van Nuys has not done it. Figures are made up for the test.
 */

export const WEEK = countWeekFrom("2026-12-07")
/** Monday Dec 14, 9:00 am in Los Angeles. */
export const MONDAY_9AM = new Date("2026-12-14T17:00:00Z")

const buns: DisplayUnit = { noun: "buns", one: "bun", per: 1, whole: true }
const cartons: DisplayUnit = { noun: "cartons", one: "carton", per: 1, whole: false }
const lb: DisplayUnit = { noun: "lb", one: "lb", per: 1, whole: false }

function figs(f: { had: number; sold: number; left: number; missing: number; dollars?: number | null }, tag: PlainFigures["tag"]): PlainFigures {
  return {
    tag,
    reason: null,
    start: null,
    bought: null,
    had: f.had,
    sold: f.sold,
    left: f.left,
    missing: f.missing,
    logged: 0,
    extra: null,
    dollars: f.dollars ?? null,
    rough: false,
    movedIn: 0,
    movedOut: 0,
  }
}

export function row(id: string, name: string, unit: DisplayUnit | null, f: PlainFigures): PlainRow {
  return { id, name, rawName: name, hasPhoto: false, unit, figs: f, before: null, bar: barShares(f), moves: [], since: [], boxes: null }
}

const cant: PlainFigures = { ...figs({ had: 0, sold: 0, left: 0, missing: 0 }, "cant"), had: null, sold: null, left: null, missing: null, reason: "No bill for it" }

const hollywoodRows: PlainRow[] = [
  row("i-bun", "Potato buns", buns, figs({ had: 2130, sold: 1700, left: 191, missing: 239, dollars: 100.4 }, "missing")),
  row("i-beef", "Ground beef", lb, figs({ had: 400, sold: 300, left: 40, missing: 60, dollars: 228.6 }, "missing")),
  row("i-milk", "Oat milk", cartons, figs({ had: 35, sold: 16, left: 19, missing: 0 }, "over")),
  row("i-ok", "Lettuce", lb, figs({ had: 50, sold: 45, left: 5, missing: 0 }, "ok")),
  row("i-cant", "Pickles", null, cant),
]

const glendaleRows: PlainRow[] = [
  row("i-bun", "Potato buns", buns, figs({ had: 1800, sold: 1500, left: 100, missing: 200, dollars: 200 }, "missing")),
  row("i-ok", "Lettuce", lb, figs({ had: 40, sold: 38, left: 2, missing: 0 }, "ok")),
]

const tally = (rows: PlainRow[]) => tallyOf(rows.map((r) => r.figs))

export function sampleBoard(): LatestBoard {
  return {
    list: 5,
    stores: [
      {
        store: { id: "s-holly", name: "Hollywood", accent: "var(--ct-store-1)" },
        last: { id: "c-h2", storeId: "s-holly", at: "2026-12-14T05:40:00.000Z", doneAt: "2026-12-14T05:40:00.000Z", flowAt: "2026-12-14T05:40:00.000Z", by: "Maria", minutes: 34, late: false },
        week: { countId: "c-h2", label: "Dec 7 to Dec 13", tally: tally(hollywoodRows), rows: hollywoodRows, span: { from: "2026-12-07T05:00:00.000Z", to: "2026-12-14T05:40:00.000Z" }, weekKey: "2026-12-07" },
      },
      {
        store: { id: "s-glen", name: "Glendale", accent: "var(--ct-store-2)" },
        last: { id: "c-g2", storeId: "s-glen", at: "2026-12-14T04:02:00.000Z", doneAt: "2026-12-14T04:02:00.000Z", flowAt: "2026-12-14T04:02:00.000Z", by: "José", minutes: 20, late: false },
        week: { countId: "c-g2", label: "Dec 7 to Dec 13", tally: tally(glendaleRows), rows: glendaleRows, span: { from: "2026-12-07T04:00:00.000Z", to: "2026-12-14T04:02:00.000Z" }, weekKey: "2026-12-07" },
      },
      {
        store: { id: "s-van", name: "Van Nuys", accent: "var(--ct-store-3)" },
        last: { id: "c-v1", storeId: "s-van", at: "2026-12-07T05:00:00.000Z", doneAt: "2026-12-07T05:00:00.000Z", flowAt: "2026-12-07T05:00:00.000Z", by: "Ana", minutes: 30, late: false },
        week: { countId: "c-v1", label: "Nov 30 to Dec 6", tally: tally(glendaleRows), rows: glendaleRows, span: { from: "2026-11-30T05:00:00.000Z", to: "2026-12-07T05:00:00.000Z" }, weekKey: "2026-11-30" },
      },
    ],
  }
}

const t = (dollars: number | null): Tally => ({ missing: 1, over: 0, ok: 1, cant: 0, missingALotDollars: dollars, allMissingDollars: dollars })

/** The week before: $186 at Hollywood and $100 at Glendale, $286 in all. */
export const BEFORE = new Map<string, Tally>([
  ["s-holly", t(186)],
  ["s-glen", t(100)],
])
