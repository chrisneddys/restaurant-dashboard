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
import { hasStoreBar, hasWindow, ownsPhoneHead } from "@/lib/counter/route-shape"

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
  it("replaces the phone shell's top bar on Inventory's home, a store's screen, Sizes and list and the one-item page", () => {
    for (const tab of ["", "/store/s_hw", "/setup", "/item/ing_1"]) expect(hasStoreBar(`/m/count${tab}`)).toBe(true)
  })
  it("does not on the pages that hang off the section, on the desk, or anywhere else", () => {
    for (const path of ["/m/count/walk", "/m/count/item", "/m/count/store", "/m/count/bought", "/dashboard/count", "/m", "/m/counting", "/m/operations/inventory/counts"]) {
      expect(hasStoreBar(path)).toBe(false)
    }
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
