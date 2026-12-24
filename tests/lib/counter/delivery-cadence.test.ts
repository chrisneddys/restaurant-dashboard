import { describe, expect, it } from "vitest"
import { deliveryCadence } from "@/lib/counter/delivery-cadence"

const on = (storeId: string, ...days: string[]) => days.map((d) => ({ storeId, date: new Date(`${d}T00:00:00Z`) }))

describe("deliveryCadence", () => {
  it("reads three stores billed on the same Mondays and Thursdays as twice a week, not daily", () => {
    const week = ["2026-11-30", "2026-12-03", "2026-12-07", "2026-12-10", "2026-12-14"]
    expect(deliveryCadence([...on("a", ...week), ...on("b", ...week), ...on("c", ...week)])).toBe(3.5)
  })
  it("does not mix stores that are delivered on different days", () => {
    expect(deliveryCadence([...on("a", "2026-12-01", "2026-12-08"), ...on("b", "2026-12-02", "2026-12-09")])).toBe(7)
  })
  it("counts two bills on one day as one delivery", () => {
    expect(deliveryCadence(on("a", "2026-12-01", "2026-12-01", "2026-12-04"))).toBe(3)
  })
  it("has nothing to say about a single delivery day per store", () => {
    expect(deliveryCadence([...on("a", "2026-12-01"), ...on("b", "2026-12-04"), { storeId: "a", date: null }])).toBeNull()
  })
})
