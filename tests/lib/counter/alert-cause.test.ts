import { carryScope } from "@/lib/counter/carry-scope"
import { describe, expect, it } from "vitest"
import { alertCause } from "@/lib/counter/alert-cause"

const at = { storeId: "s1", source: "STORE_CHECK", target: "STORE_CHECK", occurredOn: new Date("2026-12-24") }

describe("alertCause", () => {
  it("opens the item, day, check or crew page the alert is about", () => {
    expect(alertCause({ ...at, source: "ANOMALY_EVENT", target: "MENU_ITEM", targetId: "Loaded Fries" })?.href).toBe(
      "/dashboard/menu/catalog/loaded-fries?store=s1&range=custom&from=2026-12-24&to=2026-12-24",
    )
    expect(alertCause({ ...at, source: "ANOMALY_EVENT", target: "REVENUE" })?.href).toBe("/dashboard/stores/s1/day?date=2026-12-24")
    expect(alertCause({ ...at, metadata: { day: "2026-12-24", checks: [{ kind: "MORNING", status: "missed" }] } })?.href).toBe(
      "/dashboard/checks/history?store=s1&day=2026-12-24&kind=MORNING",
    )
    expect(alertCause({ ...at, metadata: { kind: "pin-forgot" } })?.href).toBe("/dashboard/checks/crew?store=s1")
  })

  it("draws no button for a kind with no page of its own", () => {
    expect(alertCause({ ...at, source: "ANOMALY_EVENT", target: "MENU_ITEM", targetId: null })).toBeNull()
    expect(alertCause({ ...at, source: "PRICE_DELTA", target: "PRICE" })).toBeNull()
  })
})

describe("carryScope", () => {
  const on = new URLSearchParams("range=lastweek&store=s1&tab=sales&q=x")
  it("carries the store and dates, and nothing of the page's own", () => {
    expect(carryScope("/dashboard/pnl", on)).toBe("/dashboard/pnl?range=lastweek&store=s1")
  })
  it("never replaces a store or a day the link names", () => {
    expect(carryScope("/dashboard/pnl?store=s2", on)).toBe("/dashboard/pnl?store=s2&range=lastweek")
    expect(carryScope("/dashboard/stores/s2/day?date=2026-12-24", on)).toBe("/dashboard/stores/s2/day?date=2026-12-24&store=s1")
    expect(carryScope("/dashboard/invoices#iv-needs", new URLSearchParams("store=s1"))).toBe("/dashboard/invoices?store=s1#iv-needs")
  })
})
