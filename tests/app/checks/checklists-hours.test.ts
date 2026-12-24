import { describe, expect, it } from "vitest"
import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { holiday, hoursProblem, nextHoliday, setHoliday, setTime, toggleLate, withLate } from "@/app/dashboard/(counter)/checks/checklists/hours-model"
import { pasteTasks, unpaste } from "@/app/dashboard/(counter)/checks/checklists/draft"
import { landing } from "@/app/dashboard/(counter)/checks/checklists/motion"

const NIGHT: EditorTemplate = {
  key: "g-night",
  storeId: "g",
  storeName: "Glendale",
  kind: "EVENING",
  label: "Night",
  opensAtMin: 1050,
  submitFromMin: 1470,
  dueAtMin: 1560,
  dueByWeekday: [],
  graceMin: 0,
  enabled: true,
  thanksgivingOff: false,
  thanksgivingOpensMin: null,
  thanksgivingDueMin: null,
  christmasOff: false,
  christmasOpensMin: null,
  christmasDueMin: null,
  sections: [{ id: "s1", nameEn: "Kitchen", nameEs: "", enabled: true, items: [] }],
}

describe("hours", () => {
  it("a step stops at its neighbour", () => {
    expect(setTime(NIGHT, {}, "close", 1475, false).t.dueAtMin).toBe(1485)
    expect(setTime(NIGHT, {}, "from", 1600, false).t.submitFromMin).toBe(1545)
    expect(setTime(NIGHT, {}, "close", 9999, false).t.dueAtMin).toBe(1800)
  })

  it("a typed clock is read as the next time it comes round", () => {
    expect(setTime(NIGHT, {}, "close", 180, true).t.dueAtMin).toBe(1620)
    const early = setTime(NIGHT, {}, "from", 1380, true).t
    expect([early.submitFromMin, early.dueAtMin]).toEqual([1380, 1560])
  })

  it("late nights are kept by weekday, Sunday first, and go back to none", () => {
    const late = toggleLate(NIGHT, {}, 5)
    expect(withLate(NIGHT, late).dueByWeekday).toEqual([1560, 1560, 1560, 1560, 1560, 1620, 1560])
    expect(withLate(NIGHT, toggleLate(NIGHT, late, 5)).dueByWeekday).toEqual([])
  })

  it("a holiday is usual, its own hours, or off, and never two at once", () => {
    expect(holiday(NIGHT, "christmas").mode).toBe("usual")
    const own = setHoliday(NIGHT, "christmas", "hours")
    expect([own.christmasOff, own.christmasOpensMin, own.christmasDueMin]).toEqual([false, 1020, 1200])
    const off = setHoliday(own, "christmas", "off")
    expect([off.christmasOff, off.christmasOpensMin, off.christmasDueMin]).toEqual([true, null, null])
    expect(off.thanksgivingOff).toBe(false)
    expect(setHoliday(off, "christmas", "usual")).toEqual(NIGHT)
  })

  it("says what is wrong before a save would", () => {
    expect(hoursProblem(NIGHT)).toBeNull()
    expect(hoursProblem({ ...NIGHT, dueAtMin: 1470 })).toMatch(/close after crew can submit/)
    expect(hoursProblem({ ...NIGHT, christmasOpensMin: 900, christmasDueMin: 800 })).toMatch(/^Christmas/)
  })

  it("names the next date of each holiday", () => {
    expect(nextHoliday("christmas", "2026-12-24")).toBe("Tomorrow, Dec 25")
    expect(nextHoliday("christmas", "2026-12-25")).toBe("Today, Dec 25")
    expect(nextHoliday("thanksgiving", "2026-12-24")).toBe("Thursday, Nov 25")
  })
})

describe("pasting tasks", () => {
  it("puts lines in the picked section, names new sections, and Undo takes only those out", () => {
    const p = pasteTasks(NIGHT, "- Wipe counters\nBar:\nLock fridge", "s1")
    expect(p.problem).toBeNull()
    expect(p.next.sections.map((s) => [s.nameEn, s.items.map((i) => i.en)])).toEqual([["Kitchen", ["Wipe counters"]], ["Bar", ["Lock fridge"]]])
    expect(unpaste(p.next, new Set(p.added), new Set(p.sections))).toEqual(NIGHT)
  })

  it("says when a section would be too full", () => {
    expect(pasteTasks(NIGHT, Array.from({ length: 41 }, (_, i) => `Task ${i}`).join("\n"), "s1").problem).toMatch(/41 tasks/)
  })
})

describe("dropping a row", () => {
  const rows = [0, 1, 2, 3].map((i) => ({ top: i * 50, height: 50 }))
  it("lands where its middle passes a neighbour's", () => {
    expect(landing(rows, 0, 10)).toBe(0)
    expect(landing(rows, 0, 60)).toBe(1)
    expect(landing(rows, 0, 900)).toBe(3)
    expect(landing(rows, 3, -900)).toBe(0)
  })
})
