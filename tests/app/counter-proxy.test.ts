import { describe, expect, it, vi } from "vitest"
vi.mock("next-auth/middleware", () => ({ withAuth: (handler: unknown) => handler }))
vi.mock("next/server", () => ({ NextResponse: {
  redirect: (url: URL) => url, next: () => null, rewrite: (url: URL) => url,
} }))
import proxy from "@/proxy"

function redirect(path: string): URL {
  const url = new URL(path, "https://dashboard.example")
  return (proxy as unknown as (req: unknown) => URL)({
    url: url.toString(), nextUrl: url, nextauth: { token: { role: "OWNER" } },
    headers: { get: () => "Desktop" }, cookies: { get: () => undefined },
  })
}

describe("Counter legacy redirects", () => {
  it("merges range filters into a per-store P&L destination", () => {
    const url = redirect("/dashboard/pnl/hollywood?range=d7&cmp=year")
    expect(url.pathname).toBe("/dashboard/pnl")
    expect(Object.fromEntries(url.searchParams)).toEqual({ store: "hollywood", range: "d7", cmp: "year" })
  })
  it("keeps the path's store when an old link carries a conflicting store filter", () => {
    const url = redirect("/dashboard/pnl/hollywood?store=glendale&from=2026-08-01&to=2026-08-07")
    expect(url.searchParams.get("store")).toBe("hollywood")
    expect(url.searchParams.get("from")).toBe("2026-08-01")
    expect(url.searchParams.get("to")).toBe("2026-08-07")
  })
  it("sends Stock on hand to Inventory, store kept", () => {
    const url = redirect("/dashboard/operations/inventory?store=vannuys")
    expect(url.pathname).toBe("/dashboard/count")
    expect(url.searchParams.get("store")).toBe("vannuys")
  })
  it("sends Inventory's retired screens to the store's own screen, or the home with no store", () => {
    // Layout C (2026-12-17): one screen per store. Only the store is carried, as a path.
    for (const old of ["bought", "missing", "waste", "week", "report", "shelf", "items"]) {
      const there = redirect(`/dashboard/count/${old}?store=vannuys&week=c9&item=i_beef&log=1`)
      expect(there.pathname).toBe("/dashboard/count/store/vannuys")
      expect(Object.fromEntries(there.searchParams)).toEqual({})
      expect(redirect(`/dashboard/count/${old}`).pathname).toBe("/dashboard/count")
      expect(redirect(`/dashboard/count/${old}`).search).toBe("")
      // A phone on a phone address, and a phone on the old desk address: one hop to the phone's page.
      expect(onPhone(`/m/count/${old}?store=x`).pathname).toBe("/m/count/store/x")
      expect(onPhone(`/dashboard/count/${old}?store=x`).pathname).toBe("/m/count/store/x")
      expect(onPhone(`/dashboard/count/${old}`).pathname).toBe("/m/count")
    }
    // To order is the store screen's `order` tab.
    const order = redirect("/dashboard/count/orders?store=vannuys")
    expect(order.pathname).toBe("/dashboard/count/store/vannuys")
    expect(Object.fromEntries(order.searchParams)).toEqual({ tab: "order" })
    expect(onPhone("/dashboard/count/orders?store=a b").pathname).toBe("/m/count/store/a%20b")
    expect(onPhone("/dashboard/count/orders?store=a b").searchParams.get("tab")).toBe("order")
  })
  it("leaves Inventory's home and a store's screen alone on the desk and maps each to the phone", () => {
    for (const path of ["", "/store/s_hw", "/walk", "/setup", "/item/i_beef"]) {
      expect(redirect(`/dashboard/count${path}`)).toBeNull()
      expect(onPhone(`/dashboard/count${path}`).pathname).toBe(`/m/count${path}`)
    }
  })
  it("sends the old Start a count to the count walk, on both surfaces", () => {
    expect(redirect("/dashboard/operations/inventory/count/new").pathname).toBe("/dashboard/count/walk")
    expect(onPhone("/dashboard/operations/inventory/count/new").pathname).toBe("/m/count/walk")
    expect(onPhone("/m/operations/inventory").pathname).toBe("/m/count")
    expect(onPhone("/dashboard/operations/inventory").pathname).toBe("/m/count")
  })
  it("leaves the past-counts pages where they are", () => {
    expect(redirect("/dashboard/operations/inventory/counts")).toBeNull()
  })
  it("also preserves filters on destinations without their own query", () => {
    expect(redirect("/dashboard/chat?range=d30").searchParams.get("range")).toBe("d30")
  })
})

function onPhone(path: string): URL {
  const url = new URL(path, "https://dashboard.example")
  return (proxy as unknown as (req: unknown) => URL)({
    url: url.toString(), nextUrl: url, nextauth: { token: { role: "OWNER" } },
    headers: { get: () => "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148" },
    cookies: { get: () => undefined },
  })
}

describe("Invoices tabs on a phone", () => {
  // Both sit under the `[id]` prefix. They once rewrote onto phone routes that
  // did not exist and 404'd; the phone has its own All and Prices tabs now.
  it("sends All invoices to the phone's All tab, view kept", () => {
    const url = onPhone("/dashboard/invoices/all?view=gaps")
    expect(url.pathname).toBe("/m/invoices/all")
    expect(url.searchParams.get("view")).toBe("gaps")
  })
  it("sends Prices to the phone's Prices tab", () => {
    expect(onPhone("/dashboard/invoices/prices").pathname).toBe("/m/invoices/prices")
  })
  it("still carries an invoice id to the phone's invoice page", () => {
    expect(onPhone("/dashboard/invoices/cabc123").pathname).toBe("/m/invoices/cabc123")
  })
})
