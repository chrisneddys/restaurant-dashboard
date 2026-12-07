// @vitest-environment jsdom
/**
 * Inventory's chrome: no date control in the bar (the pages pick their own
 * time, so it changed nothing beside Summary's week tabs), and the past
 * inventories light the Items tab they are reached from.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"

const nav = vi.hoisted(() => ({ path: "/dashboard/count" }))
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }))

import { SubNav } from "@/components/counter/shell/sub-nav"
import { COUNT_TABS, PAST_COUNTS_HREF, PHONE_INVENTORY_TABS } from "@/lib/counter/nav"
import { hasWindow } from "@/lib/counter/route-shape"

afterEach(cleanup)

describe("the date control", () => {
  it("is not drawn on any Inventory route, desk or phone", () => {
    for (const base of ["/dashboard/count", "/m/count"]) {
      for (const tab of ["", "/orders", "/waste", "/missing", "/items", "/walk", "/setup", "/item/ing_1"]) {
        expect(hasWindow(`${base}${tab}`)).toBe(false)
      }
    }
  })
  it("is not drawn on the past inventories on a phone: the list is every one ever done", () => {
    expect(hasWindow("/m/operations/inventory/counts")).toBe(false)
    expect(hasWindow("/m/operations/inventory/counts/sc_1")).toBe(false)
  })
  it("still is on pages that read a range", () => {
    expect(hasWindow("/dashboard/pnl")).toBe(true)
    expect(hasWindow("/m/cogs")).toBe(true)
    expect(hasWindow("/dashboard/counting")).toBe(true)
  })
})

describe("the lit tab", () => {
  const lit = () => screen.getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.textContent)

  it("is the tab itself on a tab", () => {
    nav.path = "/dashboard/count/missing"
    render(<SubNav items={COUNT_TABS} label="Inventory sections" />)
    expect(lit()).toEqual(["Missing"])
  })
  it("is Items on the past inventories and on one of them, desk and phone", () => {
    nav.path = PAST_COUNTS_HREF
    render(<SubNav items={COUNT_TABS} label="Inventory sections" />)
    expect(lit()).toEqual(["Items"])
    cleanup()
    nav.path = `${PAST_COUNTS_HREF}/sc_1`
    render(<SubNav items={COUNT_TABS} label="Inventory sections" />)
    expect(lit()).toEqual(["Items"])
    cleanup()
    nav.path = "/m/operations/inventory/counts"
    render(<SubNav items={PHONE_INVENTORY_TABS} label="Inventory sections" />)
    expect(lit()).toEqual(["Items"])
  })
})
