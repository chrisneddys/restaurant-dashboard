import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { checkDetail, minutesOf, onShift, type ShiftRow } from "@/lib/checks/history-check"
import { cellWords } from "@/lib/checks/history-month"
import type { GridCell, GridMark, GridStore } from "@/lib/checks/data"
import { laInstant } from "@/lib/checks/time"

const DAY = "2026-12-20"
const at = (min: number) => laInstant(DAY, min)
const shift = (userId: number, from: number, to: number, firstName: string | null = "Ana"): ShiftRow => ({ userId, startTime: at(from), endTime: at(to), crewId: null, firstName, lastName: "Mora" })

describe("who was scheduled for a missed check", () => {
  const night = [at(17 * 60 + 30), at(27 * 60)] as const
  it("names the night crew with their hours, not a morning shift that ran over", () => {
    expect(onShift([shift(1, 1050, 1620), shift(2, 540, 1110, "Bo")], ...night)).toEqual([{ name: "Ana M.", crewId: null, hours: "5:30 pm to 3 am" }])
  })
  it("joins a split shift into one row and leaves out someone with no name", () => {
    expect(onShift([shift(1, 1050, 1260), shift(1, 1290, 1620), shift(3, 1050, 1620, null)], ...night)).toHaveLength(1)
  })
})

describe("one check in full", () => {
  let n = 0
  const mark = (itemId: string, min: number, more: Partial<GridMark> = {}): GridMark => ({
    id: `m${n++}`, itemId, itemText: `Task ${itemId}`, sectionName: "Kitchen", done: true, note: null, crewName: "Ana M.", crewMemberId: "c1", at: at(min), hasPhoto: false, review: null, reviewNote: null, ...more,
  })
  const store = {
    id: "h", name: "Hollywood", preOpen: false, pausedSince: null, closedDays: [], cells: [],
    templates: [{ id: "t", kind: "MORNING", enabled: true, createdAt: at(0), itemCount: 3, opensAtMin: 540, submitFromMin: 900, dueAtMin: 1020, graceMin: 30 }],
  } as unknown as GridStore
  const cell = (marks: GridMark[], more: Partial<GridCell> = {}): GridCell => ({ day: DAY, kind: "MORNING", status: "partial", submission: null, startedBy: null, marks, stepMarks: [], done: marks.length, total: 3, people: [], ...more })

  it("keeps an unticked task out of the done list and the replay, but in the log", () => {
    const d = checkDetail(store, cell([mark("a", 600), mark("b", 610), mark("b", 611, { done: false })]), [], at(1200))
    expect(d.sections.flatMap((s) => s.done.map((t) => t.itemId))).toEqual(["a"])
    expect(d.sections[0].done[0]).toMatchObject({ by: "Ana M.", crewId: "c1", at: "10:00 am", late: false })
    expect(d.replay?.ticks.map((t) => [t.itemId, t.m])).toEqual([["a", 600]])
    expect(d.log.map((l) => l.undone)).toEqual([false, false, true])
  })

  it("flags a rush only when many ticks land together", () => {
    const quick = Array.from({ length: 8 }, (_, i) => mark(`q${i}`, 600 + i * 0.1))
    const slow = Array.from({ length: 8 }, (_, i) => mark(`s${i}`, 600 + i * 30))
    expect(checkDetail(store, cell(quick), [], at(1200)).replay?.rush).toMatchObject({ count: 8, by: "Ana M." })
    expect(checkDetail(store, cell(slow), [], at(1200)).replay?.rush).toBeNull()
  })

  it("says when photos were removed instead of showing them", () => {
    const d = checkDetail(store, cell([mark("a", 600, { hasPhoto: true, photoGoneAt: new Date("2027-01-20T20:00:00Z") }), mark("b", 610, { hasPhoto: true })]), [], at(1200))
    expect(d.photos.map((p) => p.itemId)).toEqual(["b"])
    expect(d.photosRemoved).toEqual({ count: 1, on: "Jan 20" })
  })

  it("names the schedule only on a missed check, and replays nothing when nothing was ticked", () => {
    const row = shift(1, 540, 1050)
    expect(checkDetail(store, cell([], { status: "missed" }), [row], at(1200))).toMatchObject({ replay: null, scheduled: [{ name: "Ana M." }] })
    expect(checkDetail(store, cell([]), [row], at(1200)).scheduled).toEqual([])
  })

  it("counts past midnight across a clock change, never a minute ahead of the clock", () => {
    // Clocks went back at 2 am on Nov 1, 2026: 2:30 am is still 26.5 hours into Oct 31.
    expect(minutesOf("2026-10-31")(new Date("2026-11-01T10:30:00Z"))).toBe(1590)
    expect(Math.floor(minutesOf(DAY)(new Date(at(600).getTime() + 59_999)))).toBe(600)
  })
})

describe("the calendar's words for a check", () => {
  const base = { rec: null, done: 0, total: 8, opened: false, preOpen: false, opens: at(540), closes: at(1050) }
  it("keeps closed, paused, switched off, not open yet and before apart from missed", () => {
    expect(cellWords("missed", base)).toMatchObject({ tone: "bad", word: "Missed", unopened: true })
    const quiet = [cellWords("closed", base), cellWords("closed", { ...base, preOpen: true }), cellWords("paused", base), cellWords("off", base), cellWords("before", base)]
    expect(quiet.map((w) => w.word)).toEqual(["Closed", "Not open", "Paused", "Off", ""])
    expect(quiet.every((w) => w.tone === "rest")).toBe(true)
    expect(new Set(quiet.map((w) => w.how)).size).toBe(5)
  })
})
