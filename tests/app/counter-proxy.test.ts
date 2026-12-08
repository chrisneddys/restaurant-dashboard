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
  it("sends the retired Inventory tabs to where they went, query kept, on both surfaces", () => {
    const shelf = redirect("/dashboard/count/shelf?store=vannuys&show=order")
    expect(shelf.pathname).toBe("/dashboard/count")
    const items = redirect("/dashboard/count/items?store=vannuys")
    expect(items.pathname).toBe("/dashboard/count")
    expect(items.searchParams.get("store")).toBe("vannuys")
    expect(onPhone("/m/count/items?store=x").pathname).toBe("/m/count")
    // One item was open on the old Items tab: its sheet on Bought vs sold, `?item=` kept.
    const open = redirect("/dashboard/count/items?store=vannuys&item=i_beef")
    expect(open.pathname).toBe("/dashboard/count/bought")
    expect(Object.fromEntries(open.searchParams)).toEqual({ store: "vannuys", item: "i_beef" })
    expect(onPhone("/m/count/items?item=i_beef").pathname).toBe("/m/count/bought")
    expect(onPhone("/dashboard/count/items").pathname).toBe("/m/count")
    expect(Object.fromEntries(shelf.searchParams)).toEqual({ store: "vannuys", show: "order" })
    const report = redirect("/dashboard/count/report?store=vannuys&count=c1")
    expect(report.pathname).toBe("/dashboard/count/missing")
    expect(Object.fromEntries(report.searchParams)).toEqual({ store: "vannuys", count: "c1" })
    // A phone on a phone address, and a phone on the old desk address.
    expect(onPhone("/m/count/shelf?store=x").pathname).toBe("/m/count")
    expect(onPhone("/m/count/shelf?store=x").searchParams.get("store")).toBe("x")
    expect(onPhone("/m/count/report").pathname).toBe("/m/count/missing")
    expect(onPhone("/dashboard/count/shelf").pathname).toBe("/m/count")
    expect(onPhone("/dashboard/count/report?store=x").pathname).toBe("/m/count/missing")
    expect(onPhone("/dashboard/count/report?store=x").searchParams.get("store")).toBe("x")
  })
  it("leaves Inventory's home and its five screens alone on the desk and maps each to the phone", () => {
    for (const tab of ["", "/week", "/orders", "/waste", "/bought", "/missing"]) {
      expect(redirect(`/dashboard/count${tab}`)).toBeNull()
      expect(onPhone(`/dashboard/count${tab}`).pathname).toBe(`/m/count${tab}`)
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
