import { describe, expect, it, vi } from "vitest"

// A render's `cache`: one value for the whole test file, like one request.
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>()
  return {
    ...actual,
    cache: <T extends (...a: never[]) => unknown>(fn: T) => {
      let v: unknown
      let set = false
      return ((...a: never[]) => {
        if (!set) {
          v = fn(...a)
          set = true
        }
        return v
      }) as T
    },
  }
})

import { batchedDayRows, planReads, type DayRange } from "@/lib/counter/day-batch"

const r = (first: string, last: string): DayRange => ({ first, last })

describe("planReads", () => {
  it("merges overlapping ranges into one read", () => {
    const plans = planReads([r("2026-09-28", "2026-11-20"), r("2026-09-24", "2026-11-19")])
    expect(plans).toEqual([{ read: r("2026-09-24", "2026-11-20"), members: [1, 0] }])
  })

  it("folds a day inside a long range into it", () => {
    const plans = planReads([r("2026-11-19", "2026-11-19"), r("2026-08-31", "2026-11-19")])
    expect(plans).toEqual([{ read: r("2026-08-31", "2026-11-19"), members: [1, 0] }])
  })

  it("never reads more days than the separate reads would", () => {
    // Yesterday and the same day last week: one 8-day read would read 6 days
    // nobody asked for, so they stay two reads.
    const plans = planReads([r("2026-11-19", "2026-11-19"), r("2026-11-12", "2026-11-12")])
    expect(plans.map((p) => p.read)).toEqual([r("2026-11-12", "2026-11-12"), r("2026-11-19", "2026-11-19")])
  })
})

describe("batchedDayRows", () => {
  const rows = [
    { day: "2026-11-10", v: 1 },
    { day: "2026-11-12", v: 2 },
    { day: "2026-11-19", v: 3 },
  ]

  it("shares one read and gives each caller only its own days, as its own copy", async () => {
    const load = vi.fn(async (range: DayRange) =>
      rows.filter((x) => x.day >= range.first && x.day <= range.last),
    )
    const ask = (range: DayRange) =>
      batchedDayRows({ group: "g1", range, load, dayOf: (x) => x.day })

    const [wide, narrow] = await Promise.all([ask(r("2026-11-10", "2026-11-19")), ask(r("2026-11-12", "2026-11-19"))])
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith(r("2026-11-10", "2026-11-19"))
    expect(wide.map((x) => x.v)).toEqual([1, 2, 3])
    expect(narrow.map((x) => x.v)).toEqual([2, 3])
    narrow[0].v = 99
    expect(wide[1].v).toBe(2)
  })

  it("fails every caller of a failed read", async () => {
    const load = vi.fn(async () => {
      throw new Error("down")
    })
    const ask = (range: DayRange) =>
      batchedDayRows({ group: "g2", range, load, dayOf: (x: { day: string }) => x.day })
    const results = await Promise.allSettled([ask(r("2026-11-10", "2026-11-12")), ask(r("2026-11-11", "2026-11-12"))])
    expect(results.map((x) => x.status)).toEqual(["rejected", "rejected"])
    expect(load).toHaveBeenCalledTimes(1)
  })
})

describe("batchedDayRows with loadMany", () => {
  const rows = [
    { day: "2026-11-12", v: 1 },
    { day: "2026-11-15", v: 2 },
    { day: "2026-11-19", v: 3 },
  ]
  const inAny = (ranges: DayRange[]) =>
    rows.filter((x) => ranges.some((g) => x.day >= g.first && x.day <= g.last))

  it("reads ranges kept apart in one call, each caller cut to its own days", async () => {
    const load = vi.fn(async (range: DayRange) => inAny([range]))
    const loadMany = vi.fn(async (ranges: DayRange[]) => inAny(ranges))
    const ask = (range: DayRange) =>
      batchedDayRows({ group: "many1", range, load, loadMany, dayOf: (x) => x.day })

    // Yesterday and the same day last week: never one 8-day read, but one call.
    const [today, lastWeek] = await Promise.all([ask(r("2026-11-19", "2026-11-19")), ask(r("2026-11-12", "2026-11-12"))])
    expect(load).not.toHaveBeenCalled()
    expect(loadMany).toHaveBeenCalledTimes(1)
    expect(loadMany.mock.calls[0][0]).toEqual([r("2026-11-12", "2026-11-12"), r("2026-11-19", "2026-11-19")])
    expect(today).toEqual([{ day: "2026-11-19", v: 3 }])
    expect(lastWeek).toEqual([{ day: "2026-11-12", v: 1 }])
    // Not the day between them.
    expect([...today, ...lastWeek].some((x) => x.day === "2026-11-15")).toBe(false)

    // A later caller inside either range is cut from that read.
    const again = await ask(r("2026-11-12", "2026-11-12"))
    expect(again).toEqual([{ day: "2026-11-12", v: 1 }])
    expect(loadMany).toHaveBeenCalledTimes(1)
    expect(load).not.toHaveBeenCalled()
  })

  it("uses load, not loadMany, when the ranges merge into one read", async () => {
    const load = vi.fn(async (range: DayRange) => inAny([range]))
    const loadMany = vi.fn(async (ranges: DayRange[]) => inAny(ranges))
    const ask = (range: DayRange) =>
      batchedDayRows({ group: "many2", range, load, loadMany, dayOf: (x) => x.day })
    await Promise.all([ask(r("2026-11-12", "2026-11-19")), ask(r("2026-11-15", "2026-11-19"))])
    expect(load).toHaveBeenCalledTimes(1)
    expect(loadMany).not.toHaveBeenCalled()
  })
})
