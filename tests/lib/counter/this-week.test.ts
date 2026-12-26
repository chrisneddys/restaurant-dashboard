import { describe, expect, it } from "vitest"
import { missingDollars, type PlainFigures, type Tally, type WhoDid } from "@/lib/counter/inventory-plain"
import type { BoardCell, BoardWeek } from "@/lib/counter/inventory-board"
import { agoWords, countedWords, itemSay, lookFirst, openStore, sumParts, weekSay, weekTone } from "@/lib/counter/this-week"

const tally = (t: Partial<Tally>): Tally => ({ missing: 0, over: 0, ok: 0, cant: 0, missingALotDollars: null, allMissingDollars: null, ...t })
const who: WhoDid = { at: "2026-12-14T06:02:00Z", doneAt: "2026-12-14T06:02:00Z", by: "Maria", minutes: 34, late: false }
const store = (id: string, name: string) => ({ id, name, accent: "x" })
const G = store("g", "Glendale"), H = store("h", "Hollywood"), V = store("v", "Van Nuys")
const done = (t: Partial<Tally>): BoardCell => ({ kind: "done", countId: "c", who, tally: tally(t) })
const open = (countId: string | null): BoardCell => ({ kind: "open", countId, done: 14, total: 33, by: null, startedAt: null })
const week = (cells: Record<string, BoardCell>, current = false): BoardWeek => ({ key: "2026-12-07", end: "Dec 13", endLong: "Sun Dec 13", current, cells })
const said = (w: BoardWeek) => weekSay(w, [G, H, V]).map((s) => s.text).join(" ")

describe("missingDollars", () => {
  it("is the tally's own figure when a priced item went missing", () => {
    expect(missingDollars(tally({ missing: 1, ok: 3, allMissingDollars: 40, missingALotDollars: 40 }))).toBe(40)
  })
  it("is $0, not unknown, when everything worked out and nothing is missing a lot", () => {
    expect(missingDollars(tally({ ok: 12, over: 3 }))).toBe(0)
  })
  it("stays unknown with items missing and no price, or nothing worked out", () => {
    expect(missingDollars(tally({ missing: 2, ok: 5 }))).toBeNull()
    expect(missingDollars(tally({ cant: 7 }))).toBeNull()
  })
})

describe("a week in a sentence", () => {
  it("names the store missing the most and who was not counted", () => {
    expect(said(week({ g: { kind: "none" }, h: done({ missing: 1, allMissingDollars: 40 }), v: done({ missing: 1, allMissingDollars: 10 }) }))).toBe(
      "of food is missing for the week ending Dec 13. Hollywood is missing the most. Glendale was not counted.",
    )
  })
  it("says a store has no price rather than adding it in as nothing", () => {
    expect(said(week({ g: done({ missing: 2 }), h: done({ missing: 1, allMissingDollars: 40 }), v: done({ ok: 3, allMissingDollars: 0 }) }))).toContain("What is missing at Glendale has no price yet.")
  })
  it("says who is counting now and who has not started", () => {
    expect(said(week({ g: open("o"), h: open(null), v: open(null) }, true))).toBe("Glendale is counting now, 14 of 33 done. Hollywood and Van Nuys have not started.")
  })
  it("no store counted", () => {
    expect(said(week({ g: { kind: "none" }, h: { kind: "none" }, v: { kind: "none" } }))).toBe("No store was counted for the week ending Dec 13.")
  })
  it("dots: now, missing a lot, not all counted, all well", () => {
    const three = (c: BoardCell) => ({ g: done({ ok: 1 }), h: done({ ok: 1 }), v: c })
    expect([week(three(open(null)), true), week(three(done({ missing: 1 }))), week(three({ kind: "none" })), week(three(done({ over: 1 })))].map((w) => weekTone(w).tone)).toEqual(["now", "bad", "late", "ok"])
  })
})

it("opens on the store asked for, else missing the most, else being entered", () => {
  const w = week({ g: open("o"), h: done({ allMissingDollars: 5, ok: 1 }), v: done({ allMissingDollars: 9, ok: 1 }) })
  expect(openStore(w, [G, H, V], "h")).toBe("h")
  expect(openStore(w, [G, H, V], "someone_elses")).toBe("v")
  expect(openStore(week({ g: open(null), h: open("o"), v: open(null) }), [G, H, V], null)).toBe("h")
})

it("look at these first: missing a lot only, most dollars first over every store, no price last, four at most", () => {
  const p = (dollars: number | null, tag = "missing") => [{ tag, missing: 3, dollars }]
  const item = (id: string, points: Record<string, unknown>) => ({ id, name: id, rawName: id, hasPhoto: false, unit: null, points })
  const board = { stores: [{ ...G, crewLink: null }, { ...H, crewLink: null }], items: [item("a", { g: p(5), h: p(50) }), item("b", { g: p(null), h: p(900, "over") }), item("c", { g: p(20), h: p(1) }), item("d", { g: [null], h: p(2) })] }
  expect(lookFirst(board as never, 0).map((x) => [x.id, x.storeId])).toEqual([["a", "h"], ["c", "g"], ["a", "g"], ["d", "h"]])
})

const BUNS = { noun: "buns", one: "bun", per: 1, whole: true }
const figs = (f: Partial<PlainFigures>): PlainFigures => ({ tag: "ok", reason: null, start: 120, bought: 480, had: 600, sold: 420, left: 100, missing: 80, logged: 0, extra: null, dollars: 40, rough: false, movedIn: 0, movedOut: 0, ...f })
const move = (dir: "in" | "out", qty: number) => ({ id: dir, dir, store: G, qty, words: "", saidAt: who.at, by: null, source: "button" })
const words = (f: Partial<PlainFigures>, moves: ReturnType<typeof move>[] = []) => itemSay({ figs: figs(f), unit: BUNS, moves }, "Hollywood").say.map((s) => s.text).join(" ")

describe("an opened item", () => {
  it("says what happened in one sentence", () => {
    expect(words({ tag: "missing" })).toBe("Hollywood had 600 buns and sold 420. 100 are on the shelf, so 80 are missing, about $40.")
    expect(words({ tag: "missing", left: 0, missing: 1, dollars: null })).toBe("Hollywood had 600 buns and sold 420. None is on the shelf, so 1 is missing.")
    expect(words({ tag: "over", sold: 90, left: 270 })).toBe("Hollywood sold 90 buns and still has 270. That is about 3 weeks of it on the shelf.")
    expect(words({ missing: null, extra: 12 })).toContain("It has 12 buns more than it should.")
    expect(words({ tag: "cant", reason: "No recipe uses it." })).toBe("No recipe uses it.")
  })
  it("puts what moved and what was thrown out in the sentence and in the sum, in the order it is done", () => {
    const row = { figs: figs({ tag: "missing", logged: 6 }), moves: [move("out", 144), move("in", 12)] }
    expect(words({ tag: "missing", logged: 6 }, row.moves)).toContain("had 600 buns, got 12 from Glendale, moved 144 to Glendale, threw out 6 and sold 420.")
    expect(sumParts(row).map((s) => `${s.sign}${s.value} ${s.label}`)).toEqual(["120 Started with", "+480 Came in", "+12 From Glendale", "\u2212420 Sold", "\u22126 Thrown out", "\u2212144 To Glendale", "\u2212100 Left", "=80 Missing"])
  })
  it("ends the sum in Extra when there is more than there should be", () => {
    expect(sumParts({ figs: figs({ missing: null, extra: 12 }), moves: [] }).at(-1)).toMatchObject({ label: "Extra", value: 12, tone: "warn" })
  })
})

it("who counted it, how long it took and whether it was late", () => {
  expect(countedWords(who)).toBe("Counted Dec 13 at 10:02 pm by Maria, took 34 min")
  expect(countedWords({ ...who, by: null, minutes: null, late: true })).toBe("Counted Dec 13 at 10:02 pm, done late")
})

it("how long ago, up to an hour", () => {
  const ago = (min: number) => agoWords(new Date(Date.parse(who.at) - min * 60_000).toISOString(), who.at)
  expect([ago(0), ago(4), ago(60)]).toEqual(["Just now", "4 min ago", null])
})
