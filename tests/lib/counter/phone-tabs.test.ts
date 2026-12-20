import { describe, it, expect } from "vitest"
import { activePhoneTab, isPhoneAskPath, PHONE_ASK_HREF, PHONE_TABS } from "@/lib/counter/phone-tabs"

describe("the phone bar's tabs (owner, 2026-12-20)", () => {
  it("is four word tabs — Ask is the CNE AI key, not a tab", () => {
    expect(PHONE_TABS.map((t) => [t.label, t.href])).toEqual([
      ["Today", "/m"],
      ["Inventory", "/m/count"],
      ["Invoices", "/m/invoices"],
      ["More", "/m/more"],
    ])
    expect(PHONE_TABS.some((t) => t.href === PHONE_ASK_HREF)).toBe(false)
  })

  it("lights the design's own tab on each route, deepest prefix winning", () => {
    expect(activePhoneTab("/m")).toBe("today")
    expect(activePhoneTab("/m/pnl/s1")).toBe("today")
    expect(activePhoneTab("/m/operations")).toBe("more")
    expect(activePhoneTab("/m/operations/inventory")).toBe("count")
    expect(activePhoneTab("/m/operations/vendors")).toBe("invoices")
    expect(activePhoneTab("/m/invoices/I28517")).toBe("invoices")
    expect(activePhoneTab("/m/nowhere")).toBe("today")
  })

  it("names Ask as a destination of its own, which lights no tab", () => {
    expect(activePhoneTab("/m/ask")).toBe("ask")
    expect(activePhoneTab("/m/ask/t_1")).toBe("ask")
    expect(PHONE_TABS.map((t) => t.id)).not.toContain("ask")
  })

  it("is in ask mode on the phone Ask page and below it, and nowhere else", () => {
    expect(isPhoneAskPath("/m/ask")).toBe(true)
    expect(isPhoneAskPath("/m/ask/t_1")).toBe(true)
    expect(isPhoneAskPath("/m/asking")).toBe(false)
    expect(isPhoneAskPath("/m")).toBe(false)
    expect(isPhoneAskPath("/dashboard/ask")).toBe(false)
  })
})
