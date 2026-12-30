// @vitest-environment jsdom
/**
 * Inventory's chrome: no date control in the bar (the pages pick their own
 * time), one way back from the pages that hang off the section, and the
 * store bar in place of the phone shell's top bar on the home list and its
 * screens.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"

const nav = vi.hoisted(() => ({ path: "/dashboard/count" }))
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }))

import { SubNav } from "@/components/counter/shell/sub-nav"
import { INVENTORY_TABS, PAST_COUNTS_HREF, PHONE_INVENTORY_TABS } from "@/lib/counter/nav"
import { hasStoreBar, hasStorePick, hasWindow, ownsPhoneHead } from "@/lib/counter/route-shape"

afterEach(cleanup)

describe("the date control", () => {
  it("is not drawn on any Inventory route, desk or phone", () => {
    for (const base of ["/dashboard/count", "/m/count"]) {
      for (const tab of ["", "/week", "/orders", "/waste", "/bought", "/missing", "/walk", "/setup", "/item/ing_1"]) {
        expect(hasWindow(`${base}${tab}`)).toBe(false)
      }
    }
  })
  it("is not drawn on the past inventories on a phone: the list is every one ever done", () => {
    expect(hasWindow("/m/operations/inventory/counts")).toBe(false)
    expect(hasWindow("/m/operations/inventory/counts/sc_1")).toBe(false)
  })
  it("is not in the phone's top bar on Menu items, whose page draws its own", () => {
    expect(hasWindow("/m/menu/items")).toBe(false)
    expect(hasWindow("/m/menu/items/new")).toBe(false)
    expect(hasWindow("/m/menu/catalog")).toBe(true)
    expect(hasWindow("/dashboard/menu/items")).toBe(true)
  })
  it("still is on pages that read a range", () => {
    expect(hasWindow("/dashboard/pnl")).toBe(true)
    expect(hasWindow("/m/cogs")).toBe(true)
    expect(hasWindow("/dashboard/counting")).toBe(true)
  })
})

describe("the way back", () => {
  const links = () => screen.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")])

  it("is one link to Inventory's home on the past inventories, desk and phone, never lit as if it were the page", () => {
    nav.path = PAST_COUNTS_HREF
    render(<SubNav items={INVENTORY_TABS} label="Inventory" />)
    expect(links()).toEqual([["‹ Inventory", "/dashboard/count", null]])
    cleanup()
    nav.path = "/m/operations/inventory/counts/sc_1"
    render(<SubNav items={PHONE_INVENTORY_TABS} label="Inventory" />)
    expect(links()).toEqual([["‹ Inventory", "/m/count", null]])
  })
})

describe("the store bar", () => {
  it("replaces the phone shell's top bar on Inventory's four pages and the one-item page", () => {
    for (const tab of ["", "/order", "/history", "/setup", "/item/ing_1"]) expect(hasStoreBar(`/m/count${tab}`)).toBe(true)
  })
  it("does not on the pages that hang off the section, on the desk, or anywhere else", () => {
    for (const path of ["/m/count/walk", "/m/count/item", "/m/count/store/s_hw", "/m/count/bought", "/dashboard/count", "/m", "/m/counting", "/m/operations/inventory/counts"]) {
      expect(hasStoreBar(path)).toBe(false)
    }
  })
})

describe("phone pages about every store at once", () => {
  const PAGES = ["/m/shop", "/m/shop/orders", "/m/screens", "/m/monitoring", "/m/monitoring/agents/matcher", "/m/developer", "/m/admin/people", "/m/ingredients/prices"]
  it("offer no store and no dates, so the bar that would hold nothing is left off", () => {
    for (const path of PAGES) expect([path, hasStorePick(path), hasWindow(path), ownsPhoneHead(path)]).toEqual([path, false, false, true])
  })
  it("keep the bar where it still holds the way back", () => {
    expect([hasStorePick("/m/invoices/prices"), ownsPhoneHead("/m/invoices/prices")]).toEqual([false, false])
  })
  it("Alerts and Decisions keep the store and lose the dates they never read", () => {
    for (const path of ["/m/alerts", "/m/decisions"]) expect([hasStorePick(path), hasWindow(path), ownsPhoneHead(path)]).toEqual([true, false, false])
    for (const path of ["/m/ingredients", "/m/ingredients/ing_1", "/m/invoices", "/m/stores/s1"]) expect(hasStorePick(path)).toBe(true)
    expect(hasWindow("/m/ingredients/ing_1")).toBe(true)
  })
})

describe("pages with their own head", () => {
  it("leave the shell's top bar off: the store-bar pages and Ask", () => {
    for (const path of ["/m/count", "/m/count/setup", "/m/ask", "/m/ask/"]) expect(ownsPhoneHead(path)).toBe(true)
  })
  it("keep it everywhere else", () => {
    for (const path of ["/m", "/m/orders", "/m/asking", "/m/ask/x", "/dashboard/ask", "/m/count/walk"]) {
      expect(ownsPhoneHead(path)).toBe(false)
    }
  })
})
