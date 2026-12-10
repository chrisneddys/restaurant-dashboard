import { describe, it, expect } from "vitest"
import { itemFlow, onHand, THROWN_OUT_REASONS, type ItemFlowInput, type TrimInfo } from "@/lib/counter/item-flow"

const measured: TrimInfo = { factor: 0.77, measuredAt: new Date("2026-12-01"), spread: 0.08, note: null }
const unmeasured: TrimInfo = { factor: 1, measuredAt: null, spread: null, note: null }

const base: ItemFlowInput = {
  start: 25, cameIn: 75, end: 30, sold: 46.0,
  trim: measured,
  logged: [{ reason: "EXPIRY", qty: 3 }],
  cost: 1.6,
}

describe("itemFlow", () => {
  it("tomato week from the mock-up", () => {
    const f = itemFlow(base)
    expect(f.used).toBe(70)
    expect(f.sold).toBe(46)
    expect(f.trim.state).toBe("measured")
    if (f.trim.state === "measured") expect(f.trim.qty).toBeCloseTo(13.74, 2)
    expect(f.thrownOut).toBe(3)
    expect(f.otherLogged).toBe(0)
    expect(f.short).toBeCloseTo(7.26, 2)
    expect(f.shortDollars).toBeCloseTo(11.6, 1)
    expect(f.withinSpread).toBe(false)
  })

  it("not measured: trim is said, short counts none", () => {
    const f = itemFlow({ ...base, trim: unmeasured })
    expect(f.trim).toEqual({ state: "not_measured" })
    // used 70 - sold 46 - logged 3 (thrown out) = 21; no trim subtracted.
    expect(f.short).toBeCloseTo(21, 6)
  })

  it("factor set but never measured is still not measured", () => {
    const f = itemFlow({ ...base, trim: { factor: 0.77, measuredAt: null, spread: 0.08, note: null } })
    expect(f.trim.state).toBe("not_measured")
    expect(f.short).toBeCloseTo(21, 6)
  })

  it("theft and returns are other logged, not thrown out", () => {
    const f = itemFlow({ ...base, logged: [{ reason: "THEFT", qty: 2 }, { reason: "SUPPLIER_RETURN", qty: 1 }] })
    expect(f.thrownOut).toBe(0)
    expect(f.otherLogged).toBe(3)
  })

  it("the thrown-out set is the five waste reasons", () => {
    expect([...THROWN_OUT_REASONS].sort()).toEqual(["BURNT", "DAMAGE", "DROPPED", "EXPIRY", "REMAKE"])
  })

  it("measured trim with sold unknown: qty is null, short null", () => {
    const f = itemFlow({ ...base, sold: null })
    expect(f.trim).toEqual({ state: "measured", qty: null })
    expect(f.short).toBeNull()
    expect(f.shortDollars).toBeNull()
    expect(f.withinSpread).toBeNull()
  })

  it("withinSpread true when short is small against used", () => {
    // used 70, sold 66, trim measured at factor 1 (qty 0), nothing logged: short 4, 4/70 ≈ 0.057 ≤ 0.08.
    const f = itemFlow({ ...base, sold: 66, trim: { factor: 1, measuredAt: new Date("2026-12-01"), spread: 0.08, note: null }, logged: [] })
    expect(f.short).toBeCloseTo(4, 6)
    expect(f.withinSpread).toBe(true)
  })

  it("measured trim with no spread: withinSpread null", () => {
    const f = itemFlow({ ...base, trim: { factor: 0.77, measuredAt: new Date("2026-12-01"), spread: null, note: null } })
    expect(f.trim.state).toBe("measured")
    expect(f.short).toBeCloseTo(7.26, 2)
    expect(f.withinSpread).toBeNull()
  })

  it("logged waste with nothing sold goes negative, never NaN", () => {
    const f = itemFlow({ start: 10, cameIn: 0, end: 10, sold: 0, trim: measured, logged: [{ reason: "EXPIRY", qty: 3 }], cost: 2 })
    expect(f.used).toBe(0)
    expect(f.short).toBe(-3)
    expect(Number.isNaN(f.short)).toBe(false)
    expect(Number.isNaN(f.shortDollars)).toBe(false)
    expect(f.withinSpread).toBeNull()
  })

  it("no price: amounts given, dollars null", () => {
    const f = itemFlow({ ...base, cost: null })
    expect(f.short).toBeCloseTo(7.26, 2)
    expect(f.shortDollars).toBeNull()
  })

  it("a missing inventory end: used and short null", () => {
    const f = itemFlow({ ...base, end: null })
    expect(f.used).toBeNull()
    expect(f.short).toBeNull()
    expect(f.shortDollars).toBeNull()
    expect(f.withinSpread).toBeNull()
  })
})

describe("onHand", () => {
  it("start + came in − sold − trim − thrown out − other logged, with no end count", () => {
    // 25 + 75 − 46 − 13.74 (measured trim) − 3 (expiry) = 37.26.
    expect(onHand({ ...base, end: null })).toBeCloseTo(37.26, 2)
    expect(onHand({ ...base, end: null, logged: [{ reason: "THEFT", qty: 2 }] })).toBeCloseTo(38.26, 2)
  })

  it("unmeasured trim subtracts nothing", () => {
    expect(onHand({ ...base, trim: unmeasured })).toBeCloseTo(51, 6)
  })

  it("is null when start, came in or sold is unknown", () => {
    expect(onHand({ ...base, start: null })).toBeNull()
    expect(onHand({ ...base, cameIn: null })).toBeNull()
    expect(onHand({ ...base, sold: null })).toBeNull()
  })

  it("with both counts, end equals on hand less short", () => {
    const f = itemFlow(base)
    expect(onHand(base)! - f.short!).toBeCloseTo(base.end!, 6)
  })
})
