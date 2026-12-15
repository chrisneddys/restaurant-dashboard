import { describe, it, expect } from "vitest"
import { decodeSaved, encodeSaved } from "@/lib/counter/adapters/ingredient-saved-json"

// What `cached` does to a payload: JSON out, JSON back.
const roundTrip = <T,>(v: T): T => decodeSaved<T>(JSON.parse(JSON.stringify(encodeSaved(v))))

describe("ingredient-saved-json", () => {
  it("brings back Dates, NaN, ±Infinity and -0 through JSON", () => {
    const v = {
      at: new Date("2026-08-20T00:00:00.000Z"),
      bad: new Date(NaN),
      n: [NaN, Infinity, -Infinity, -0, 0, 1.5],
      nested: { lines: [{ d: new Date("2025-01-02T03:04:05.678Z"), x: null }] },
    }
    const back = roundTrip(v)
    expect(back.at).toEqual(v.at)
    expect(back.at).toBeInstanceOf(Date)
    expect(Number.isNaN(back.bad.getTime())).toBe(true)
    expect(Number.isNaN(back.n[0])).toBe(true)
    expect(back.n.slice(1, 3)).toEqual([Infinity, -Infinity])
    expect(Object.is(back.n[3], -0)).toBe(true)
    expect(Object.is(back.n[4], 0)).toBe(true)
    expect(back.nested).toEqual(v.nested)
  })

  it("drops an undefined property as JSON does, and keeps key order", () => {
    const back = roundTrip({ b: 1, a: undefined, c: "x" })
    expect(Object.keys(back)).toEqual(["b", "c"])
  })

  it("refuses a Map", () => {
    expect(() => encodeSaved({ m: new Map() })).toThrow()
  })
})
