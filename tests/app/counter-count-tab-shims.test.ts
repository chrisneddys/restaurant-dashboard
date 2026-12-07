/**
 * Inventory went from six tabs to five. The two addresses that went away
 * (Shelf, Count report) forward to Items and Missing on both surfaces.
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
import PhoneShelf from "@/app/(mobile)/m/(counter)/count/shelf/page"
import PhoneReport from "@/app/(mobile)/m/(counter)/count/report/page"

beforeEach(() => {
  h.permanentRedirect.mockClear()
})

describe.each([
  ["/dashboard/count/shelf", DeskShelf, "/dashboard/count/items"],
  ["/dashboard/count/report", DeskReport, "/dashboard/count/missing"],
  ["/m/count/shelf", PhoneShelf, "/m/count/items"],
  ["/m/count/report", PhoneReport, "/m/count/missing"],
] as const)("%s", (_old, Page, to) => {
  it("forwards to its new tab", async () => {
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow(`REDIRECT ${to}`)
  })

  it("keeps the store and the count picked", async () => {
    await expect(Page({ searchParams: Promise.resolve({ store: "a b", count: "c1" }) })).rejects.toThrow(`REDIRECT ${to}?store=a+b&count=c1`)
  })
})
