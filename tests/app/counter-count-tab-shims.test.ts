/**
 * Inventory went from six tabs to five, then from tabs to a home list
 * (2026-12-07). The addresses that went away forward on both surfaces: Shelf
 * and Items to Inventory's home, Count report to Not accounted for.
 * `src/proxy.ts` does it before render (`counter-proxy.test.ts`); these pages
 * are the fallback, and they keep the query: a bookmarked store or count
 * must survive the hop.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const h = vi.hoisted(() => ({
  // The real `permanentRedirect` throws to stop the render; so does this one.
  permanentRedirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`) }),
}))
vi.mock("next/navigation", () => ({ permanentRedirect: h.permanentRedirect }))

import DeskShelf from "@/app/dashboard/(counter)/count/shelf/page"
import DeskReport from "@/app/dashboard/(counter)/count/report/page"
import DeskItems from "@/app/dashboard/(counter)/count/items/page"
import PhoneItems from "@/app/(mobile)/m/(counter)/count/items/page"
import PhoneShelf from "@/app/(mobile)/m/(counter)/count/shelf/page"
import PhoneReport from "@/app/(mobile)/m/(counter)/count/report/page"

beforeEach(() => {
  h.permanentRedirect.mockClear()
})

describe.each([
  ["/dashboard/count/shelf", DeskShelf, "/dashboard/count"],
  ["/dashboard/count/items", DeskItems, "/dashboard/count"],
  ["/m/count/items", PhoneItems, "/m/count"],
  ["/dashboard/count/report", DeskReport, "/dashboard/count/missing"],
  ["/m/count/shelf", PhoneShelf, "/m/count"],
  ["/m/count/report", PhoneReport, "/m/count/missing"],
] as const)("%s", (_old, Page, to) => {
  it("forwards to where its content went", async () => {
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow(`REDIRECT ${to}`)
  })

  it("sends an old Items link with one item open to that item's sheet on Bought vs sold", async () => {
    if (!_old.endsWith("/items")) return
    await expect(Page({ searchParams: Promise.resolve({ store: "s1", item: "i_beef" }) })).rejects.toThrow(new Error(`REDIRECT ${to}/bought?store=s1&item=i_beef`))
  })

  it("keeps the query: a bookmarked store survives the hop", async () => {
    await expect(Page({ searchParams: Promise.resolve({ store: "a b", count: "c1" }) })).rejects.toThrow(`REDIRECT ${to}?store=a+b&count=c1`)
  })
})
