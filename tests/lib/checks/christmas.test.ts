import { describe, expect, it } from "vitest"
import { DEFAULT_TEMPLATES } from "@/lib/checks/defaults"
import { isChristmas, offOn, windowBounds, type CheckWindow } from "@/lib/checks/time"

/** Christmas (2026-12-24): the owner can give December 25 its own hours or turn it off. Until then it is a usual day. LA is UTC-8. */
const tpl = (kind: "MORNING" | "EVENING"): CheckWindow => {
  const t = DEFAULT_TEMPLATES.find((x) => x.kind === kind)!
  return { ...t, dueByWeekday: [...t.dueByWeekday] }
}

describe("Christmas", () => {
  it("is December 25 alone", () => {
    expect(["2026-12-24", "2026-12-25", "2026-12-26", "2027-12-25"].map(isChristmas)).toEqual([false, true, false, true])
  })

  it("keeps the usual hours unless they are set", () => {
    for (const kind of ["MORNING", "EVENING"] as const) {
      const w = tpl(kind)
      expect(offOn("2026-12-25", w)).toBe(false)
      const plain = windowBounds("2026-12-25", w)
      const same = windowBounds("2026-12-18", w)
      expect(plain.opens.getTime() - same.opens.getTime()).toBe(7 * 864e5)
      expect(plain.due.getTime() - same.due.getTime()).toBe(7 * 864e5)
    }
  })

  it("runs its own hours that day only", () => {
    const w = { ...tpl("EVENING"), christmasOpensMin: 1020, christmasDueMin: 1200 }
    const b = windowBounds("2026-12-25", w)
    expect(b.opens.toISOString()).toBe("2026-12-26T01:00:00.000Z")
    expect(b.submitFrom.toISOString()).toBe("2026-12-26T01:00:00.000Z")
    expect(b.due.toISOString()).toBe("2026-12-26T04:00:00.000Z")
    expect(windowBounds("2026-12-26", w)).toEqual(windowBounds("2026-12-26", tpl("EVENING")))
  })

  it("off is off that day only", () => {
    const w = { ...tpl("MORNING"), christmasOff: true }
    expect(offOn("2026-12-25", w)).toBe(true)
    expect(offOn("2026-12-26", w)).toBe(false)
  })
})
