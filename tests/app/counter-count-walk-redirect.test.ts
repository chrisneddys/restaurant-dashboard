/**
 * Old links to `/dashboard/count` and `/m/count`.
 *
 * Inventory used to open on the inventory itself, and the store picker opened
 * it on the next item with `?walk=1`: that lives at `…/count/walk`, and both
 * pages send such a saved link on, store kept. Then it opened on the Summary
 * tab, with `?week=` and `?view=`; that screen is gone, so those links show
 * This week.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const h = vi.hoisted(() => ({
  // The real `redirect` throws to stop the render; so does this one.
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`) }),
  home: vi.fn(() => ({ week: Promise.resolve({ status: "empty" }) })),
}))
vi.mock("next/navigation", () => ({ redirect: h.redirect }))
vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => ({ user: { role: "OWNER", accountId: "acct_ours" } })) }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/counter/adapters/this-week", () => ({ getThisWeekSectionPromises: h.home }))
vi.mock("@/app/dashboard/(counter)/count/home-client", () => ({ HomeClient: () => null }))

import DeskPage from "@/app/dashboard/(counter)/count/(home)/page"
import PhonePage from "@/app/(mobile)/m/(counter)/count/(home)/page"

beforeEach(() => {
  h.redirect.mockClear()
  h.home.mockClear()
})

describe.each([
  ["/dashboard/count", DeskPage],
  ["/m/count", PhonePage],
] as const)("%s", (base, Page) => {
  it("sends an old count link on to the walk, with its store", async () => {
    await expect(Page({ searchParams: Promise.resolve({ store: "store_a", walk: "1" }) })).rejects.toThrow(`REDIRECT ${base}/walk?store=store_a&walk=1`)
    // Nothing is loaded for a page that is not going to render.
    expect(h.home).not.toHaveBeenCalled()
  })

  it("sends one with no store to the walk's store picker", async () => {
    await expect(Page({ searchParams: Promise.resolve({ walk: "1" }) })).rejects.toThrow(`REDIRECT ${base}/walk?walk=1`)
  })

  it("encodes the store rather than pasting it into the query", async () => {
    await expect(Page({ searchParams: Promise.resolve({ store: "a b&c", walk: "1" }) })).rejects.toThrow(`REDIRECT ${base}/walk?store=a+b%26c&walk=1`)
  })

  it("shows This week for a link to the old Summary tab: that screen is gone", async () => {
    await Page({ searchParams: Promise.resolve({ store: "store_a", week: "2026-11-23" }) })
    await Page({ searchParams: Promise.resolve({ view: "stores" }) })
    expect(h.redirect).not.toHaveBeenCalled()
  })

  it("is This week for every other link, loaded for the account, with what the link picks", async () => {
    await Page({ searchParams: Promise.resolve({ store: "store_a", inv: "c1", week: ["a", "b"] }) })
    expect(h.redirect).not.toHaveBeenCalled()
    // The account is the boundary; the store and the inventory only pick what is open. A repeated one is ignored.
    expect(h.home).toHaveBeenCalledWith({ accountId: "acct_ours", week: null, store: "store_a", inv: "c1" })
  })
})
