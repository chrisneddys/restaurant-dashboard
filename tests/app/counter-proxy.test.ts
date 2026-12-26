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
  it("sends Inventory's retired screens to This week, only the store kept", () => {
    for (const old of ["bought", "missing", "waste", "week", "report", "shelf", "items"]) {
      const there = redirect(`/dashboard/count/${old}?store=vannuys&week=c9&item=i_beef&log=1`)
      expect(there.pathname).toBe("/dashboard/count")
      expect(Object.fromEntries(there.searchParams)).toEqual({ store: "vannuys" })
      expect(redirect(`/dashboard/count/${old}`).pathname).toBe("/dashboard/count")
      expect(redirect(`/dashboard/count/${old}`).search).toBe("")
      // A phone on a phone address, and a phone on the old desk address: one hop to the phone's page.
      for (const at of ["/m/count", "/dashboard/count"]) {
        expect(onPhone(`${at}/${old}?store=x`).pathname).toBe("/m/count")
        expect(onPhone(`${at}/${old}?store=x`).search).toBe("?store=x")
      }
    }
    expect(redirect("/dashboard/count/orders?store=vannuys").pathname).toBe("/dashboard/count/order")
    expect(onPhone("/dashboard/count/orders?store=a b").pathname).toBe("/m/count/order")
    expect(onPhone("/dashboard/count/orders?store=a b").searchParams.get("store")).toBe("a b")
  })
  it("sends a store's own screen, in the weekly emails already sent, to the page each tab became", () => {
    const to = (u: URL) => u.pathname + u.search
    expect(to(redirect("/dashboard/count/store/s_hw"))).toBe("/dashboard/count?store=s_hw")
    expect(to(redirect("/dashboard/count/store/s_hw?week=c_hw_1"))).toBe("/dashboard/count?store=s_hw&inv=c_hw_1")
    expect(to(redirect("/dashboard/count/store/s_hw?tab=order"))).toBe("/dashboard/count/order?store=s_hw")
    expect(to(redirect("/dashboard/count/store/s_hw?tab=past&week=c1"))).toBe("/dashboard/count/history?store=s_hw")
    expect(to(onPhone("/dashboard/count/store/s_hw?week=c_hw_1"))).toBe("/m/count?store=s_hw&inv=c_hw_1")
    expect(to(onPhone("/m/count/store/s_hw"))).toBe("/m/count?store=s_hw")
  })
  it("leaves Inventory's pages alone on the desk and maps each to the phone", () => {
    for (const path of ["", "/order", "/history", "/walk", "/setup", "/item/i_beef"]) {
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
  it("sends the past-inventories list to History with its store, and leaves one inventory where it is", () => {
    expect(redirect("/dashboard/operations/inventory/counts").pathname).toBe("/dashboard/count/history")
    expect(redirect("/dashboard/operations/inventory/counts?store=s1").search).toBe("?store=s1")
    expect(onPhone("/m/operations/inventory/counts").pathname).toBe("/m/count/history")
    expect(redirect("/dashboard/operations/inventory/counts/sc_1")).toBeNull()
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
