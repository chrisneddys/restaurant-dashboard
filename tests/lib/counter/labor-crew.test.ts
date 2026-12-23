import { describe, expect, it } from "vitest"
import { buildLaborClock, buildLaborHours, buildLaborPeople, crewName, type LaborCrew } from "@/lib/counter/labor-crew"

const crew: LaborCrew = {
  stores: [
    { id: "h", name: "Hollywood" },
    { id: "v", name: "Van Nuys" },
  ],
  shifts: [
    // Ana: 42 h in one week at Hollywood (6 shifts of 7 h).
    ...Array.from({ length: 6 }, () => ({ storeId: "h", userId: 1, minutes: 420, weekStart: "2026-11-09" })),
    // Ben: 16 h across two weeks and two stores.
    { storeId: "h", userId: 2, minutes: 480, weekStart: "2026-11-09" },
    { storeId: "v", userId: 2, minutes: 480, weekStart: "2026-11-16" },
    // Not in the crew list.
    { storeId: "v", userId: 3, minutes: 450, weekStart: "2026-11-09" },
  ],
  weeks: [
    { userId: 1, weekStart: "2026-11-09", minutes: 2520 },
    { userId: 2, weekStart: "2026-11-09", minutes: 480 },
    { userId: 2, weekStart: "2026-11-16", minutes: 480 },
    { userId: 3, weekStart: "2026-11-09", minutes: 450 },
  ],
  alerts: [
    { storeId: "v", userId: 2, alertCode: "MISSED_CLOCK_OUT_OT_NOW" },
    { storeId: "v", userId: 2, alertCode: "MISSED_CLOCK_IN" },
    { storeId: "v", userId: 2, alertCode: "LATE_CLOCK_IN" },
    { storeId: "h", userId: 1, alertCode: "EARLY_CLOCK_IN" },
    // Flagged, never scheduled.
    { storeId: "h", userId: 4, alertCode: "MISSED_CLOCK_OUT" },
  ],
  names: [
    { userId: 1, firstName: "Ana", lastName: "garcia" },
    { userId: 2, firstName: "Ben", lastName: null },
    { userId: 4, firstName: " ", lastName: "Solo" },
  ],
}

describe("crewName", () => {
  it("is the first name and the last initial, or nothing without a first name", () => {
    expect(crewName({ userId: 1, firstName: "Ana", lastName: "garcia" })).toBe("Ana G.")
    expect(crewName({ userId: 2, firstName: "Ben", lastName: null })).toBe("Ben")
    expect(crewName({ userId: 4, firstName: " ", lastName: "Solo" })).toBeNull()
    expect(crewName(undefined)).toBeNull()
  })
})

describe("buildLaborPeople", () => {
  const view = buildLaborPeople(crew)!

  it("puts the person past 40 hours first, then missed punches", () => {
    expect(view.rows.map((r) => r.name)).toEqual(["Ana G.", "Ben", "Not in the crew list", "Not in the crew list"])
    expect(view.rows[0]).toMatchObject({ hours: "42 hours", shifts: "6 shifts", over: "2 hours over 40 the week of Nov 9", records: "", fill: 100 })
  })

  it("does not flag 40 hours spread over two weeks, and counts punches per person", () => {
    const ben = view.rows[1]
    expect(ben).toMatchObject({ hours: "16 hours", over: null, store: "Hollywood, Van Nuys" })
    expect(ben.records).toBe("2 missed punches · 1 late clock-in")
  })

  it("lists someone flagged but not scheduled without inventing hours", () => {
    const solo = view.rows.find((r) => r.key === "4")!
    expect(solo).toMatchObject({ hours: "none", shifts: "not on the schedule", records: "1 missed punch", fill: 0 })
  })

  it("says what it counted, in words", () => {
    expect(view.sentence).toBe(
      "3 people are on the published schedule for 66 hours. 1 person is scheduled past 40 hours in one week, counting every store. 2 people have a missed punch flagged.",
    )
    expect(view.note).toContain("2 people are not in the crew list yet")
    expect(view.note).toContain("not by person")
  })

  it("flags a long week the range only shows part of, from the whole week's hours", () => {
    const part = buildLaborPeople({
      ...crew,
      // One day of the range: 7 h shown, but the whole week is 40 h 5 min across two stores.
      shifts: [{ storeId: "h", userId: 1, minutes: 420, weekStart: "2026-11-09" }],
      weeks: [{ userId: 1, weekStart: "2026-11-09", minutes: 2405 }],
      alerts: [],
    })!
    expect(part.rows[0]).toMatchObject({ hours: "7 hours", over: "5 min over 40 the week of Nov 9" })
    expect(part.sentence).toContain("1 person is on the published schedule for 7 hours.")
  })

  it("keeps a name when the same person is in the crew list twice", () => {
    const twice = buildLaborPeople({
      ...crew,
      names: [
        { userId: 1, firstName: "Ana", lastName: "Garcia" },
        { userId: 1, firstName: null, lastName: null },
      ],
    })!
    expect(twice.rows[0].name).toBe("Ana G.")
  })

  it("is nothing when there is nobody", () => {
    expect(buildLaborPeople({ ...crew, shifts: [], alerts: [] })).toBeNull()
  })
})

describe("buildLaborClock", () => {
  it("counts missed punches by store, most first, and never the early or late ones", () => {
    const c = buildLaborClock(crew)
    expect(c.stores.map((s) => [s.name, s.value])).toEqual([["Van Nuys", "2"], ["Hollywood", "1"]])
    expect(c.stores[0].detail).toBe("1 missed clock-out · 1 missed clock-in · 1 person")
    expect(c.stores[0].fill).toBe(100)
    expect(c.sentence).toBe("3 missed punches were flagged on these days, most at Van Nuys (2).")
  })

  it("says none flagged only for a store Harri sent records for", () => {
    const c = buildLaborClock({ ...crew, alerts: [{ storeId: "h", userId: 1, alertCode: "EARLY_CLOCK_IN" }] })
    expect(c.stores.map((s) => [s.name, s.value, s.detail])).toEqual([
      ["Hollywood", "0", "none flagged"],
      ["Van Nuys", "no records", "Harri sent no time records for these days"],
    ])
    expect(c.sentence).toBe("No missed punches were flagged on these days. Van Nuys sent no time records.")
  })

  it("does not call a silent clock clean", () => {
    const c = buildLaborClock({ ...crew, alerts: [] })
    expect(c.stores.every((s) => s.value === "no records" && s.fill === 0)).toBe(true)
    expect(c.sentence).toBe("Harri sent no time records for these days, so missed punches cannot be counted.")
  })
})

describe("buildLaborHours", () => {
  it("draws people per hour against the busiest hour and tags the tightest", () => {
    const h = buildLaborHours(
      {
        hours: [
          { hour: 11, scheduled: 2, demand: 10.4 },
          { hour: 12, scheduled: 4, demand: 31.6 },
          { hour: 0, scheduled: 1, demand: null },
        ],
        tightest: 12,
        sentence: "Noon is the tightest hour.",
      },
      "Sat, Nov 21",
    )
    expect(h.rows.map((r) => [r.title, r.value, r.detail, r.fill, r.tight])).toEqual([
      ["11 AM", "2 people", "10 orders forecast", 50, false],
      ["12 PM", "4 people", "32 orders forecast", 100, true],
      ["12 AM", "1 person", "no forecast", 25, false],
    ])
    expect(h.sentence).toBe("Noon is the tightest hour.")
  })
})
