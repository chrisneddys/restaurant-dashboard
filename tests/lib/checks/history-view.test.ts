import { describe, expect, it } from "vitest"
import {
  dayMark, fixRows, hasDetail, isProblem, monthSentence, pickOnDay, problemsOf, resolvePick, searchMonth, timesMissed, wallRows, weekGroup,
  type HistoryCell, type HistoryMonth, type HistoryNote, type PhotoMonth, type SearchMonth,
} from "@/lib/checks/history-view"
import { minutesLabel } from "@/lib/checks/time"

const cell = (s: number, day: string, kind: HistoryCell["kind"], tone: HistoryCell["tone"], more: Partial<HistoryCell> = {}): HistoryCell => ({
  s, day, kind, tone, word: tone === "good" ? "Done" : tone === "warn" ? "Late" : tone === "bad" ? "Missed" : "Closed", how: "", done: tone === "good" || tone === "warn" ? 8 : 0, total: 8, ...more,
})
const month: HistoryMonth = {
  month: "2026-12",
  today: "2026-12-24",
  firstMonth: "2026-10",
  stores: [{ id: "h", name: "Hollywood" }, { id: "g", name: "Glendale" }],
  cells: [
    cell(0, "2026-12-20", "MORNING", "good"),
    cell(0, "2026-12-20", "EVENING", "bad", { unopened: true }),
    cell(1, "2026-12-20", "EVENING", "warn"),
    cell(0, "2026-12-21", "MORNING", "bad", { word: "1 not done", done: 7, missed: ["Mop"] }),
    cell(1, "2026-12-22", "MORNING", "rest"),
    cell(1, "2026-12-23", "MORNING", "good"),
    cell(0, "2026-12-24", "MORNING", "open", { word: "Open now" }),
  ],
  asOf: 1,
}
const ask = (a: Partial<{ store: string; at: string; day: string; kind: string }>) => ({ store: null, at: null, day: null, kind: null, ...a })

describe("History's calendar and picks", () => {
  it("says one word per day, and never calls a day off missed", () => {
    const on = (d: string) => dayMark(month.cells.filter((c) => c.day === d))
    expect(on("2026-12-20")).toEqual({ tone: "bad", word: "2 things" })
    expect(on("2026-12-21")).toEqual({ tone: "bad", word: "1 left" })
    expect(on("2026-12-22")).toEqual({ tone: "rest", word: "Closed" })
    expect(on("2026-12-23")).toEqual({ tone: "good", word: "" })
    expect(on("2026-12-24")).toEqual({ tone: "open", word: "Open" })
    expect(on("2026-12-25")).toBeNull()
  })

  it("counts only finished checks in the sentence", () => {
    expect(monthSentence(month, null)).toEqual({ lead: "2 of 5 checks went fine this month.", rest: "1 was never opened, and 2 had something late or left undone." })
    expect(monthSentence({ ...month, today: "2027-01-03" }, "g").lead).toBe("1 of 2 checks went fine in December.")
  })

  it("lists problems newest first, night before morning", () => {
    expect(problemsOf(month.cells).map((c) => `${c.day} ${c.kind} ${c.s}`)).toEqual(["2026-12-21 MORNING 0", "2026-12-20 EVENING 0", "2026-12-20 EVENING 1"])
    expect(month.cells.filter((c) => c.tone === "rest").some(isProblem)).toBe(false)
  })

  it("opens the newest problem, what went wrong on a picked day, or exactly the check a link names", () => {
    expect(resolvePick(month, ask({}))).toEqual({ storeId: "h", day: "2026-12-21", kind: "MORNING" })
    expect(resolvePick(month, ask({ store: "g" }))).toEqual({ storeId: "g", day: "2026-12-20", kind: "EVENING" })
    expect(pickOnDay(month, null, "2026-12-20", null)).toEqual({ storeId: "h", day: "2026-12-20", kind: "EVENING" })
    expect(resolvePick(month, ask({ store: "h", day: "2026-12-20", kind: "MORNING" }))).toEqual({ storeId: "h", day: "2026-12-20", kind: "MORNING" })
    // Not another check that happens to be near.
    expect(resolvePick(month, ask({ store: "g", day: "2026-12-21", kind: "EVENING" }))).toBeNull()
  })

  it("reads no detail for an open check or a day off", () => {
    expect(month.cells.filter((c) => !hasDetail(c)).map((c) => c.day)).toEqual(["2026-12-22", "2026-12-24"])
  })

  it("groups weeks from Monday", () => {
    expect(["2026-12-21", "2026-12-20", "2026-12-14", "2026-12-13"].map((d) => weekGroup(d, month))).toEqual(["This week", "Last week", "Last week", "Earlier in December"])
  })

  it("counts a task missed when it was left, or when nothing was done", () => {
    expect(timesMissed({ ...month, cells: [...month.cells, cell(0, "2026-12-19", "MORNING", "bad")] }, { storeId: "h", day: "2026-12-21", kind: "MORNING" }, "Mop")).toBe("Missed 2 times this month at Hollywood")
    expect(timesMissed(month, { storeId: "h", day: "2026-12-21", kind: "MORNING" }, "Mop")).toBe("Only time this month")
  })
})

describe("History's search, notes and photo wall", () => {
  const data: SearchMonth = {
    month: "2026-12", tasks: ["Mop floors", "Oil"], people: ["Ana M."], asOf: 1,
    checks: [{ storeId: "h", day: "2026-12-21", kind: "MORNING", items: [[0, 0, 600, 1], [1, -1, -1, 0], [0, 0, 610, 1, "Mop is broken"]] }],
  }
  it("finds notes and undone tasks before done ones, and nothing for one letter", () => {
    expect(searchMonth(data, null, "mop", minutesLabel).map((h) => h.what)).toEqual(["Ana M. wrote it on Mop floors", "Done 10:00 am by Ana M."])
    expect(searchMonth(data, null, "oil", minutesLabel)).toMatchObject([{ what: "Not done", bad: true }])
    expect(searchMonth(data, null, "m", minutesLabel)).toEqual([])
    expect(searchMonth(data, "g", "mop", minutesLabel)).toEqual([])
  })

  it("makes one row of the same words at one store, with every tick that carries them", () => {
    const n = (id: string, storeId: string, note: string): HistoryNote => ({ id, storeId, note, kind: "MORNING", day: "2026-12-20", task: "Oil", by: "Ana M." })
    const rows = fixRows([n("a", "h", "Jammed"), n("b", "g", "Jammed"), n("c", "h", " jammed ")], null)
    expect(rows.map((r) => r.ids)).toEqual([["a", "c"], ["b"]])
    expect(fixRows([n("a", "h", "Jammed"), n("b", "g", "Jammed")], "g").map((r) => r.ids)).toEqual([["b"]])
  })

  it("shows a night with no photo only when the task was missed", () => {
    const shot = (id: string, day: string) => ({ id, day, by: "Ana M.", at: "10:00 am", review: null, reviewNote: null })
    const photos: PhotoMonth = { month: "2026-12", asOf: 1, rows: [{ storeId: "h", kind: "MORNING", itemId: "i", task: "Mop", shots: [shot("p", "2026-12-20")] }] }
    expect(wallRows(month, photos, null)[0].shots.map((s) => [s.day, s.photo?.id ?? null])).toEqual([["2026-12-21", null], ["2026-12-20", "p"]])
    expect(wallRows(month, photos, "g")).toEqual([])
  })
})
