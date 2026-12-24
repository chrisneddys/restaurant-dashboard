import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
import { historyWindow } from "@/lib/counter/adapters/checks"

describe("historyWindow", () => {
  const today = "2026-12-22"
  it("shows the last two weeks, or the range asked for", () => {
    expect(historyWindow(today, undefined, null)).toEqual({ range: 14, toDay: today })
    expect(historyWindow(today, 7, "2026-12-20")).toEqual({ range: 7, toDay: today })
  })
  it("always holds the day a link asked for", () => {
    expect(historyWindow(today, undefined, "2026-12-01")).toEqual({ range: 30, toDay: today })
    expect(historyWindow(today, undefined, "2026-10-03")).toEqual({ range: 14, toDay: "2026-10-03" })
    expect(historyWindow(today, undefined, "2027-01-03")).toEqual({ range: 14, toDay: today })
  })
})
