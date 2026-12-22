import { describe, expect, it } from "vitest"
import { deliveryMisread, sumDeliveries } from "@/lib/inventory/usage-math"

describe("a delivery the bill itself disproves (#432)", () => {
  const cheese = { quantity: 5, unit: "LB", unitPrice: 3.65, extendedPrice: 547.5 }

  it("is a misread until the owner approves the bill", () => {
    expect(deliveryMisread(cheese, "MATCHED")).toBe(true)
    expect(deliveryMisread(cheese, "APPROVED")).toBe(false)
    expect(deliveryMisread({ ...cheese, quantity: 150 }, "MATCHED")).toBe(false)
    // Free goods have no amount to check against.
    expect(deliveryMisread({ quantity: 2, unit: "LB", unitPrice: 9, extendedPrice: 0 }, "MATCHED")).toBe(false)
  })

  it.each([
    ["a price that was never read", { quantity: 5, unit: "LB", unitPrice: 0, extendedPrice: 100 }],
    ["a discount on the line", { quantity: 10, unit: "LB", unitPrice: 20, extendedPrice: 180 }],
    ["cases billed by the pound", { quantity: 2, unit: "CS", unitPrice: 3.65, extendedPrice: 219 }],
    ["no unit", { quantity: 5, unit: null, unitPrice: 3.65, extendedPrice: 547.5 }],
  ])("does not doubt %s", (_, line) => {
    expect(deliveryMisread(line, "MATCHED")).toBe(false)
  })

  it("is left out of the sum, which says it is short", () => {
    const r = sumDeliveries([{ quantity: 10, unit: "lb" }, { quantity: 5, unit: "lb", misread: true }], "lb")
    expect(r).toEqual({ deliveriesQty: 10, partial: true })
  })
})
