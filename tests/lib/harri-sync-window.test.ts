import { describe, expect, it } from "vitest"
import { harriEditStart, harriSyncStart, laHour } from "@/lib/harri-sync-window"

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)
const end = d("2026-12-12")
const defaultStart = d("2026-12-10") // trailing 3 days

describe("harriSyncStart", () => {
  it("keeps the normal window when labor is up to date", () => {
    expect(harriSyncStart({ defaultStart, endDate: end, newestStored: d("2026-12-11") })).toEqual(defaultStart)
    expect(harriSyncStart({ defaultStart, endDate: end, newestStored: d("2026-12-09") })).toEqual(defaultStart)
  })

  it("keeps the normal window for a store with no labor stored yet", () => {
    expect(harriSyncStart({ defaultStart, endDate: end, newestStored: null })).toEqual(defaultStart)
  })

  it("reaches back to the day after the newest stored day after an outage", () => {
    // Newest row 12/6, outage 12/7-12/11: start at 12/7, not 12/10.
    expect(harriSyncStart({ defaultStart, endDate: end, newestStored: d("2026-12-06") })).toEqual(d("2026-12-07"))
  })

  it("never reaches back more than 14 days", () => {
    expect(harriSyncStart({ defaultStart, endDate: end, newestStored: d("2026-10-01") })).toEqual(d("2026-11-29"))
  })
})

describe("harriEditStart (#448)", () => {
  it("starts on the Monday of the week the usual days touch", () => {
    expect(harriEditStart(d("2026-12-10"), false)).toEqual(d("2026-12-07"))
    expect(harriEditStart(d("2026-12-07"), false)).toEqual(d("2026-12-07"))
    // A Sunday belongs to the week before it, not the one starting tomorrow.
    expect(harriEditStart(d("2026-12-13"), false)).toEqual(d("2026-12-07"))
  })

  it("takes the week before as well on the nightly run", () => {
    expect(harriEditStart(d("2026-12-10"), true)).toEqual(d("2026-11-30"))
  })

  it("reads the hour in LA, summer and winter", () => {
    expect(laHour(new Date("2026-12-10T11:30:00Z"))).toBe(3)
    expect(laHour(new Date("2026-07-10T07:30:00Z"))).toBe(0)
  })
})
