import { describe, expect, it } from "vitest"
import { hoursOf, hourSpan, itemNames, narrowedSentence, narrowOrders, salesOf, type DayOrder } from "@/lib/counter/day-orders"

const order = (id: string, hour: number, o: Partial<DayOrder> = {}): DayOrder => ({
  id, number: id, storeId: "s1", platform: "ubereats", at: new Date(Date.UTC(2026, 11, 20, hour, 5)),
  subtotal: 20, discount: 0, commission: 4, items: [{ name: "Slider", quantity: 1 }], ...o,
})
const day = [order("a", 11), order("b", 18, { discount: -5 }), order("c", 18, { items: [{ name: "Shake", quantity: 3 }] })]
const all = { hour: null, discounted: false, item: null, platforms: [] }

describe("one day's orders, narrowed", () => {
  it("reads the hour off the store's clock and keeps quiet hours at zero", () => {
    const hours = hoursOf(day)
    expect(hours.map((h) => h.hour)).toEqual([11, 12, 13, 14, 15, 16, 17, 18])
    expect(hours.at(-1)).toMatchObject({ orders: 2, discounted: 1 })
    expect(hours.reduce((t, h) => t + h.orders, 0)).toBe(day.length)
  })

  it("narrows by hour, discount, item and app together", () => {
    const ids = (by: object) => narrowOrders(day, { ...all, ...by }).map((o) => o.id)
    expect(ids({})).toEqual(["a", "b", "c"])
    expect(ids({ hour: 18 })).toEqual(["b", "c"])
    expect(ids({ hour: 18, discounted: true })).toEqual(["b"])
    expect(ids({ item: "Shake" })).toEqual(["c"])
    expect(ids({ platforms: ["doordash"] })).toEqual([])
  })

  it("takes a discount off sales once, whichever way it is signed", () => {
    expect(salesOf(day)).toBe(55)
  })

  it("names the hour across noon and midnight", () => {
    expect([11, 12, 18, 23, 0].map(hourSpan)).toEqual(["11 am to noon", "noon to 1 pm", "6 to 7 pm", "11 pm to midnight", "midnight to 1 am"])
  })

  it("counts discounted orders against the ones in the same hour", () => {
    expect(narrowedSentence(day, { ...all, hour: 18, discounted: true })).toBe("1 of the 2 orders between 6 pm and 7 pm had a discount. It took $5.00 off.")
    expect(narrowedSentence(day, { ...all, hour: 12 })).toBe("No orders between noon and 1 pm.")
  })

  it("lists items by how many were sold", () => {
    expect(itemNames(day)).toEqual(["Shake", "Slider"])
  })
})
