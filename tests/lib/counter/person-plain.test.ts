import { describe, expect, it } from "vitest"
import { knownRecords, missingClockOuts, shiftFlags, shiftRows, type PersonPunch, type PersonShift } from "@/lib/counter/person-plain"
import { MISSED_CLOCK_IN_CODES, MISSED_CLOCK_OUT_CODES } from "@/lib/counter/time-records"

const [IN] = MISSED_CLOCK_IN_CODES
const [OUT] = MISSED_CLOCK_OUT_CODES
const punch = (id: string, day: string, code: string, lateMin: number | null = null): PersonPunch => ({ id, storeId: "s", store: "Hollywood", day, code, lateMin })
const shift: PersonShift = { id: "sh", storeId: "s", store: "Hollywood", day: "2026-12-20", start: "2026-12-20T16:00:00.000Z", end: "2026-12-20T23:30:00.000Z", minutes: 450 }

describe("one person's days", () => {
  it("lets a late clock-in answer the missing one Harri flagged first", () => {
    expect(shiftFlags([punch("1", "d", IN), punch("2", "d", "LATE_CLOCK_IN", 12)]).words).toEqual(["clocked in 12 minutes late"])
    expect(shiftFlags([punch("1", "d", IN)]).words).toEqual(["no clock-in flagged"])
  })

  it("reads the shift on the store's clock and marks a missing clock-out", () => {
    const [row] = shiftRows([shift], [punch("1", "2026-12-20", OUT)], false)
    expect(row).toMatchObject({ bad: true, end: "No clock-out", sub: "Scheduled 4:00 pm to 11:30 pm. No clock-out flagged" })
  })

  it("keeps a flagged day that has no shift on file", () => {
    const rows = shiftRows([shift], [punch("1", "2026-12-21", OUT)], false)
    expect(rows.map((r) => r.day)).toEqual(["2026-12-21", "2026-12-20"])
  })

  it("counts a punch flagged three times once", () => {
    expect(missingClockOuts([punch("1", "a", OUT), punch("2", "a", OUT), punch("3", "b", OUT)])).toBe(2)
  })

  it("offers a write-up the punches and the tasks missed on checks they worked", () => {
    const known = knownRecords({
      shifts: [shift],
      punches: [punch("1", "2026-12-20", OUT)],
      checks: [{ storeId: "s", store: "Hollywood", kind: "EVENING", day: "2026-12-21", done: 1, notes: 0, missed: ["Mop"] }],
    })
    expect(known.map((k) => k.kind)).toEqual(["task", "punch"])
    expect(known[0].href).toBe("/dashboard/checks/task?store=s&kind=EVENING&item=Mop&day=2026-12-21")
  })
})
