import { describe, expect, it } from "vitest"
import { overchargesIn, storeGapsIn } from "@/lib/counter/overcharge"
import type { PricedReading } from "@/lib/counter/price-move"

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
let n = 0
const bill = (iso: string, cost: number, extra: Partial<PricedReading> = {}): PricedReading => {
  n += 1
  return { at: day(iso), cost, qty: 10, key: "7441436", shape: 27, vendor: "Sysco", bill: { id: `b${n}`, number: `${n}`, line: 1 }, ...extra }
}
const steady = (...days: string[]) => days.map((d) => bill(d, 28))

describe("overchargesIn", () => {
  it("finds the one high bill between normal ones, with the dollars", () => {
    const high = bill("2026-12-21", 47, { qty: 6 })
    const [o, ...rest] = overchargesIn([...steady("2026-12-03", "2026-12-08", "2026-12-14", "2026-12-18"), high, ...steady("2026-12-23")])
    expect(rest).toEqual([])
    expect(o).toMatchObject({ usual: 28, back: true })
    expect(o.reading.bill).toEqual(high.bill)
    expect(o.extra).toBeCloseTo(19 * 6)
  })

  it("finds both when two stores are billed high on one day", () => {
    const out = overchargesIn([
      ...steady("2026-12-03", "2026-12-08", "2026-12-14", "2026-12-18"),
      bill("2026-12-21", 47),
      bill("2026-12-21", 47),
      ...steady("2026-12-23", "2026-12-26"),
    ])
    expect(out).toHaveLength(2)
  })

  it("says nothing yet about whether it came back when it is the newest bill", () => {
    expect(overchargesIn([...steady("2026-12-03", "2026-12-08", "2026-12-14", "2026-12-18"), bill("2026-12-21", 47)])[0].back).toBe(false)
  })

  it("leaves out a price that moved and stayed, up or down", () => {
    const up = [...steady("2026-11-10", "2026-11-14", "2026-11-18", "2026-11-22", "2026-11-26", "2026-11-30", "2026-12-04"), bill("2026-12-10", 40), bill("2026-12-14", 40), bill("2026-12-18", 40)]
    expect(overchargesIn(up)).toEqual([])
    const down = [bill("2026-11-20", 47), bill("2026-11-24", 47), ...steady("2026-11-28", "2026-12-02", "2026-12-06", "2026-12-10", "2026-12-14", "2026-12-18")]
    expect(overchargesIn(down)).toEqual([])
  })

  it("leaves out produce, whose price is never the same twice", () => {
    expect(overchargesIn([80, 112, 92, 86, 114, 70, 99, 85].map((c, i) => bill(`2026-12-${10 + i}`, c)))).toEqual([])
  })

  it("leaves out a misread case, small change, too few bills, and another vendor, code or case size", () => {
    const four = steady("2026-12-03", "2026-12-08", "2026-12-14", "2026-12-23")
    expect(overchargesIn([...four, bill("2026-12-18", 28 * 6)])).toEqual([])
    expect(overchargesIn([...four, bill("2026-12-18", 40, { qty: 0.3 })])).toEqual([])
    expect(overchargesIn([...four.slice(1), bill("2026-12-18", 47)])).toEqual([])
    for (const other of [{ vendor: "Vitco" }, { key: "9" }, { shape: 30 }]) {
      expect(overchargesIn([...four, bill("2026-12-18", 47, other)])).toEqual([])
    }
  })
})

describe("storeGapsIn", () => {
  const asOf = day("2026-12-28")
  const at = (storeId: string, cost: number, ...days: string[]) => days.map((d) => bill(d, cost, { storeId }))
  const gaps = (...bills: PricedReading[][]) => storeGapsIn(bills.flat(), asOf)

  it("finds the stores that pay more, dearest first, with a bill from each", () => {
    const [g, ...rest] = gaps(at("hw", 66, "2026-12-08", "2026-12-15", "2026-12-22"), at("vn", 80, "2026-12-09", "2026-12-16"), at("gl", 83, "2026-12-14", "2026-12-21"))
    expect(rest).toEqual([])
    expect([g.low.storeId, g.low.reading.at]).toEqual(["hw", day("2026-12-22")])
    expect(g.high.map((h) => [h.storeId, h.extra])).toEqual([["gl", 340], ["vn", 280]])
    expect(g.high[0].reading.at).toEqual(day("2026-12-21"))
  })

  it("sets bill against bill, so a rise at both stores is not counted as the gap", () => {
    const [g] = gaps(at("hw", 50, "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"), at("hw", 60, "2026-12-14", "2026-12-21"), at("vn", 60, "2026-11-30", "2026-12-07"), at("vn", 70, "2026-12-14", "2026-12-21"))
    expect(g.extra).toBe(400)
    expect([g.high[0].reading.cost, g.high[0].against, g.low.reading.cost]).toEqual([70, 60, 60])
  })

  it("leaves out a price that went up for everyone, when the stores were not billed in the same weeks", () => {
    expect(gaps(at("hw", 66, "2026-11-20", "2026-11-24"), at("vn", 80, "2026-12-16", "2026-12-20"))).toEqual([])
  })

  it("leaves out prices that swing at both stores, and one that has since evened out", () => {
    const swing = (s: string) => [...at(s, 28, "2026-12-03", "2026-12-10", "2026-12-17"), ...at(s, 47, "2026-12-06", "2026-12-13", "2026-12-20")]
    expect(gaps(swing("hw"), swing("vn"))).toEqual([])
    expect(gaps(at("hw", 66, "2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"), at("vn", 80, "2026-12-02"), at("vn", 66, "2026-12-09", "2026-12-16", "2026-12-23"))).toEqual([])
    // Dearer for most of the window, but the last bill is back level: nothing left to ask for.
    expect(gaps(at("hw", 66, "2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"), at("vn", 80, "2026-12-02", "2026-12-09", "2026-12-16"), at("vn", 66, "2026-12-23"))).toEqual([])
  })

  it("sets a store against another's older bills when that store stopped buying it, and asks for more proof", () => {
    const hw = at("hw", 10, "2026-10-17", "2026-10-24", "2026-10-31", "2026-11-07", "2026-11-14", "2026-11-20", "2026-11-27")
    const vn = at("vn", 23, "2026-12-26", "2026-12-28")
    const [g, ...rest] = gaps(hw, vn)
    expect(rest).toEqual([])
    expect([g.old, g.extra, g.low.storeId, g.low.reading.at, g.high[0].against]).toEqual([true, 260, "hw", day("2026-11-27"), 10])
    // One bill, too short a run before, already back down, both stores at the new price, or up by less than half.
    expect(gaps(hw, vn.slice(0, 1))).toEqual([])
    expect(gaps(hw.slice(-3), vn)).toEqual([])
    expect(gaps(hw, at("vn", 23, "2026-12-20", "2026-12-24"), at("vn", 10, "2026-12-28"))).toEqual([])
    expect(gaps(hw, at("hw", 23, "2026-12-24", "2026-12-27"), vn)).toEqual([])
    // Bought again since at the new price, weeks apart from the other store's: it went up for everyone.
    expect(gaps(hw, at("vn", 23, "2026-12-05", "2026-12-08"), at("hw", 23, "2026-12-20"))).toEqual([])
    expect(gaps(hw, at("vn", 14, "2026-12-26", "2026-12-28"))).toEqual([])
    // Bills in the same weeks never read as an old one.
    expect(gaps(at("hw", 66, "2026-12-08", "2026-12-15"), at("vn", 80, "2026-12-09", "2026-12-16"))[0].old).toBe(false)
  })

  it("needs two bills from each store, the same vendor, code and case, a real difference and real money", () => {
    const hw = at("hw", 66, "2026-12-08", "2026-12-15")
    expect(gaps(hw, at("vn", 80, "2026-12-09"))).toEqual([])
    expect(gaps(hw, at("vn", 70, "2026-12-09", "2026-12-16"))).toEqual([])
    expect(gaps(hw, at("vn", 80, "2026-12-09", "2026-12-16").map((r) => ({ ...r, qty: 0.1 })))).toEqual([])
    for (const other of [{ vendor: "Vitco" }, { key: "9" }, { shape: 30 }]) {
      expect(gaps(hw, at("vn", 80, "2026-12-09", "2026-12-16").map((r) => ({ ...r, ...other })))).toEqual([])
    }
  })
})
