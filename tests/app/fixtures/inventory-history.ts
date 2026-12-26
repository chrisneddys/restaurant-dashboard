import type { BoardCell, BoardItem, BoardPoint, InventoryBoard } from "@/lib/counter/inventory-board"

/**
 * Three stores over four weeks. Hollywood did every one, Van Nuys skipped a
 * week, Glendale's first was Dec 6 and it is being entered now.
 */
const who = (day: string) => ({ at: `${day}T06:00:00Z`, doneAt: `${day}T06:00:00Z`, by: "Maria", minutes: 34, late: false })
const done = (id: string, dollars: number | null, t: Partial<Record<"missing" | "over" | "ok" | "cant", number>> = {}): BoardCell => ({
  kind: "done", countId: id, who: who("2026-12-14"), tally: { missing: 1, over: 0, ok: 2, cant: 0, missingALotDollars: dollars, allMissingDollars: dollars, ...t },
})
const open = (countId: string | null, n: number): BoardCell => ({ kind: "open", countId, done: n, total: 4, by: null, startedAt: null })
const p = (tag: "missing" | "over" | "ok" | "cant", missing: number | null, dollars: number | null): BoardPoint => ({ tag, missing, dollars })
const item = (id: string, name: string, unit: BoardItem["unit"], points: BoardItem["points"]): BoardItem => ({ id, name, rawName: name, hasPhoto: false, unit, points })

export const HW = { id: "s_hw", name: "Hollywood", accent: "var(--ct-store-1)", crewLink: null }
export const VN = { id: "s_vn", name: "Van Nuys", accent: "var(--ct-store-2)", crewLink: null }
export const GL = { id: "s_gl", name: "Glendale", accent: "var(--ct-store-3)", crewLink: null }

export function board(): InventoryBoard {
  return {
    stores: [HW, VN, GL],
    list: 4,
    weeks: [
      { key: "2026-11-30", end: "Dec 6", endLong: "Sun Dec 6", current: false, cells: { s_hw: done("h1", 40), s_vn: done("v1", 120), s_gl: { kind: "first", countId: "g1", who: who("2026-12-07") } } },
      { key: "2026-12-07", end: "Dec 13", endLong: "Sun Dec 13", current: false, cells: { s_hw: done("h2", 300), s_vn: { kind: "none" }, s_gl: done("g2", 20, { missing: 0 }) } },
      { key: "2026-12-14", end: "Dec 20", endLong: "Sun Dec 20", current: false, cells: { s_hw: done("h3", 90, { missing: 1, over: 1 }), s_vn: done("v3", 150), s_gl: { kind: "none" } } },
      { key: "2026-12-21", end: "Dec 27", endLong: "Sun Dec 27", current: true, cells: { s_hw: open(null, 0), s_vn: open(null, 0), s_gl: open("g4", 3) } },
    ],
    items: [
      item("i_buns", "Burger buns", { noun: "buns", one: "bun" } as BoardItem["unit"], {
        s_hw: [p("ok", 10, 5), p("missing", 200, 100), p("missing", 100, 50), null], s_vn: [p("ok", 0, 0), null, p("ok", 20, 10), null], s_gl: [null, p("ok", 0, 0), null, null],
      }),
      item("i_beef", "Ground beef", { noun: "lb", one: "lb" } as BoardItem["unit"], {
        s_hw: [p("ok", 9, 35), p("missing", 50, 200), p("over", 10, 40), null], s_vn: [p("missing", 30, 120), null, p("missing", 35, 140), null], s_gl: [null, p("ok", 5, 20), null, null],
      }),
      item("i_foil", "Foil", { noun: "rolls", one: "roll" } as BoardItem["unit"], { s_hw: [p("ok", 1, null), p("ok", 1, null), p("ok", 0, null), null], s_vn: [null, null, null, null], s_gl: [null, null, null, null] }),
      item("i_soap", "Soap", null, { s_hw: [p("cant", null, null), p("cant", null, null), p("cant", null, null), null], s_vn: [p("cant", null, null), null, null, null], s_gl: [null, null, null, null] }),
    ],
  }
}
