import { describe, expect, it } from "vitest"
import { priceChangesSince, sellingNow, type HourDay, type PriceDay } from "@/lib/counter/screen-watch"

const sale = (day: string, price: number, n = 10, name = "Mexican Coke", storeId = "gl"): PriceDay => ({ storeId, name, price, day, n })

describe("priceChangesSince", () => {
  it("says what changed after the picture went up, and since when", () => {
    const rows = [sale("2026-11-23", 4.2), sale("2026-11-24", 4.2), sale("2026-12-19", 4.2), sale("2026-12-20", 4.5), sale("2026-12-21", 4.5), sale("2026-12-22", 4.5)]
    expect(priceChangesSince(rows, "gl", "2026-11-23")).toEqual([{ item: "Mexican Coke", was: 4.2, now: 4.5, since: "2026-12-20" }])
  })

  it("stays quiet when the picture is newer than the change, even uploaded a day early", () => {
    const rows = [sale("2026-12-18", 4.2), sale("2026-12-19", 4.2), sale("2026-12-20", 4.5), sale("2026-12-21", 4.5), sale("2026-12-22", 4.5)]
    expect(priceChangesSince(rows, "gl", "2026-12-20")).toEqual([])
    expect(priceChangesSince(rows, "gl", "2026-12-19")).toEqual([])
  })

  it("does not take one odd sale for a price", () => {
    const rows = [sale("2026-12-01", 4.2), sale("2026-12-10", 4.2), sale("2026-12-11", 4.2, 8), sale("2026-12-11", 2, 1)]
    expect(priceChangesSince(rows, "gl", "2026-12-01")).toEqual([])
    expect(priceChangesSince([sale("2026-12-01", 4.2), sale("2026-12-20", 9, 1)], "gl", "2026-12-01")).toEqual([])
  })

  it("reads the price before the upload for an item that did not sell right after it", () => {
    const rows = [sale("2026-11-20", 6.99, 3), sale("2026-12-10", 7.49, 1), sale("2026-12-20", 7.49, 3)]
    expect(priceChangesSince(rows, "gl", "2026-12-01")).toEqual([{ item: "Mexican Coke", was: 6.99, now: 7.49, since: "2026-12-10" }])
    expect(priceChangesSince(rows, "gl", "2026-12-08")).toEqual([])
    expect(priceChangesSince([sale("2026-11-20", 6.99, 3)], "gl", "2026-12-01")).toEqual([])
  })

  it("ignores another store's prices, and a price that went up and came back", () => {
    const rows = [sale("2026-12-01", 4.2), sale("2026-12-10", 4.5), sale("2026-12-20", 4.2), sale("2026-12-21", 4.2), sale("2026-12-21", 9, 10, "Mexican Coke", "hw")]
    expect(priceChangesSince(rows, "gl", "2026-12-01")).toEqual([])
  })
})

describe("an item that sells at two prices", () => {
  it("is not called a change when the mix shifts", () => {
    const rows = [sale("2026-12-01", 4, 6), sale("2026-12-01", 5, 5), sale("2026-12-20", 4, 5), sale("2026-12-20", 5, 6)]
    expect(priceChangesSince(rows, "gl", "2026-12-01")).toEqual([])
  })
})

describe("sellingNow", () => {
  const hours: HourDay[] = ["2026-12-21", "2026-12-22", "2026-12-23"].flatMap((day) => [11, 12, 13].map((hour) => ({ storeId: "gl", day, hour })))
  hours.push({ storeId: "gl", day: "2026-12-22", hour: 1 })

  it("is open in a usual hour once the day has sold something", () => {
    const open = [...hours, { storeId: "gl", day: "2026-12-24", hour: 11 }]
    expect(sellingNow(open, "gl", "2026-12-24", 12)).toBe(true)
    expect(sellingNow(open, "gl", "2026-12-24", 2)).toBe(false)
    expect(sellingNow(open, "gl", "2026-12-24", 20)).toBe(false)
  })

  it("does not take last night's sale after midnight for today", () => {
    const past = [...hours, { storeId: "gl", day: "2026-12-24", hour: 11 }, { storeId: "gl", day: "2026-12-25", hour: 0 }]
    expect(sellingNow(past, "gl", "2026-12-25", 12)).toBe(false)
    const late = ["2026-12-22", "2026-12-23", "2026-12-24"].map((day) => ({ storeId: "gl", day, hour: 0 }))
    expect(sellingNow([...past, ...late], "gl", "2026-12-25", 0)).toBe(true)
  })

  it("is closed on a day with no sales, and for a store with none on file", () => {
    expect(sellingNow(hours, "gl", "2026-12-25", 12)).toBe(false)
    expect(sellingNow(hours, "vn", "2026-12-24", 12)).toBe(false)
  })
})
