// @vitest-environment jsdom
/**
 * Inventory's home list and the screens it opens, drawn from fixture boards:
 * what each says, where each link goes, and what the three things an owner
 * does on them do (change an order amount and copy it, log waste, pick a
 * store). The words themselves are swept in `inventory-words.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ReactElement } from "react"

const nav = vi.hoisted(() => ({ search: "", path: "/dashboard/count" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
}))
const actions = vi.hoisted(() => ({ logWaste: vi.fn(async () => ({ ok: true as const, id: "w_new" })), deleteWaste: vi.fn(async () => ({ ok: true as const })) }))
vi.mock("@/lib/counter/actions/count", () => actions)

import { StoreBarStores } from "@/components/counter"
import { ready } from "@/lib/counter/section-data"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"
import { WeekClient } from "@/app/dashboard/(counter)/count/week/week-client"
import { OrderClient } from "@/app/dashboard/(counter)/count/orders/order-client"
import { WasteClient } from "@/app/dashboard/(counter)/count/waste/waste-client"
import { BoughtClient } from "@/app/dashboard/(counter)/count/bought/bought-client"
import { MissingClient } from "@/app/dashboard/(counter)/count/missing/missing-client"
import { summaryView } from "./fixtures/summary-view"
import * as hx from "./fixtures/inventory-home"

const stores = [{ id: "s_gl", name: "Chris N Eddys - Glendale", stage: "trading" }, { id: "s_vn", name: "Chris N Eddys - Van Nuys", stage: "trading" }, { id: "s_hw", name: "Chris N Eddys - Hollywood", stage: "trading" }]
const arrived = Object.assign(Promise.resolve(stores), { status: "fulfilled", value: stores }) as never

function draw(path: string, search: string, page: ReactElement) {
  nav.path = path
  nav.search = search
  return render(<StoreBarStores stores={arrived}>{page}</StoreBarStores>)
}
const text = () => document.body.textContent ?? ""
const hrefOf = (name: RegExp | string) => screen.getByRole("link", { name }).getAttribute("href")

beforeEach(() => {
  actions.logWaste.mockClear()
})
afterEach(cleanup)

describe("home", () => {
  const home = (search = "", over = {}) =>
    draw("/dashboard/count", search, (
      <HomeClient sections={{ week: ready(hx.weekBoard()), order: ready(hx.orderBoard()), bought: ready(summaryView({ weeks: 4, unchecked: true })), missing: ready(hx.missingBoard()), waste: ready(hx.wasteBoard()), ...over }} />
    ))

  it("has no tabs: a tile per store, one Do first line, and four lines that each say their answer", () => {
    home()
    expect(screen.queryByRole("tablist")).toBeNull()
    expect(text()).toContain("This week’s inventory · items of 29")
    expect(text()).toContain("Do first: Glendale and Van Nuys are entered, not finished.")
    const lines = within(screen.getByRole("list", { name: "What the inventory says" })).getAllByRole("listitem")
    expect(lines.map((l) => l.querySelector(".cu-home__label")?.firstChild?.textContent)).toEqual(["To order", "Bought vs sold", "Not accounted for", "Waste"])
    expect(lines[0].textContent).toContain("5 items · $372")
    expect(lines[0].textContent).toContain("Glendale can't tell until it's finished")
    expect(lines[2].textContent).toContain("$1,178 short · Hollywood")
    expect(lines[2].textContent).toContain("Rough figure")
    expect(lines[3].textContent).toContain("Never logged")
    expect(lines[3].textContent).toContain("Can't tell yet")
  })

  it("opens each line's own screen, and Finish them opens the week", () => {
    home()
    expect(hrefOf(/To order/)).toBe("/dashboard/count/orders")
    expect(hrefOf(/Bought vs sold/)).toBe("/dashboard/count/bought")
    expect(hrefOf(/Not accounted for/)).toBe("/dashboard/count/missing")
    expect(hrefOf(/^Waste/)).toBe("/dashboard/count/waste")
    expect(hrefOf("Log waste")).toBe("/dashboard/count/waste?log=1")
    expect(hrefOf("Finish them")).toBe("/dashboard/count/week")
  })

  it("carries the picked store into every link, and gives that store's own answers", () => {
    home("store=s_hw")
    expect(hrefOf(/To order/)).toBe("/dashboard/count/orders?store=s_hw")
    expect(hrefOf("Log waste")).toBe("/dashboard/count/waste?store=s_hw&log=1")
    expect(text()).toContain("4 items · $204")
    expect(text()).toContain("$1,178 short")
    expect(text()).not.toContain("short · Hollywood")
  })

  it("with one store left, the button opens that store's inventory at its last step", () => {
    const board = hx.weekBoard("part entered")
    home("", { week: ready({ ...board, stores: board.stores.map((s) => (s.id === "s_gl" ? { ...s, entered: 29 } : { ...s, state: "finished" as const })) }) })
    expect(text()).toContain("Do first: Glendale is entered, not finished.")
    expect(hrefOf("Finish it")).toBe("/dashboard/count/walk?store=s_gl&finish=1")
  })

  it("says nothing to do first when every store is in", () => {
    home("", { week: ready(hx.weekBoard("all done")) })
    expect(text()).not.toContain("Do first")
  })
})

describe("the store bar", () => {
  it("lists All and each store by its short name, in name order, and lights the one in the address", () => {
    draw("/dashboard/count/week", "store=s_hw", <WeekClient sections={{ week: ready(hx.weekBoard()) }} />)
    const bar = screen.getByRole("navigation", { name: "Store" })
    const links = within(bar).getAllByRole("link")
    expect(links.map((a) => a.textContent)).toEqual(["All", "Glendale", "Hollywood", "Van Nuys"])
    expect(links.map((a) => a.getAttribute("aria-current"))).toEqual([null, null, "true", null])
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/dashboard/count/week", "/dashboard/count/week?store=s_gl", "/dashboard/count/week?store=s_hw", "/dashboard/count/week?store=s_vn",
    ])
  })

  it("changes the address without loading the page again", () => {
    const push = vi.spyOn(window.history, "pushState")
    draw("/dashboard/count/week", "", <WeekClient sections={{ week: ready(hx.weekBoard()) }} />)
    fireEvent.click(within(screen.getByRole("navigation", { name: "Store" })).getByRole("link", { name: "Van Nuys" }))
    expect(push).toHaveBeenCalledWith(null, "", "/dashboard/count/week?store=s_vn")
    push.mockRestore()
  })

  it("shows each store's figure under its name on To order", () => {
    draw("/dashboard/count/orders", "", <OrderClient sections={{ order: ready(hx.orderBoard()) }} />)
    return waitFor(() => {
      expect(within(screen.getByRole("navigation", { name: "Store" })).getAllByRole("link").map((a) => a.textContent)).toEqual(["All5", "Glendale0", "Hollywood4", "Van Nuys1"])
    })
  })
})

describe("this week", () => {
  it("texts an unfinished store the two-language message with its crew link, to nobody in particular", () => {
    draw("/dashboard/count/week", "", <WeekClient sections={{ week: ready(hx.weekBoard()) }} />)
    expect(text()).toContain("1 of 3 finished")
    expect(text()).toContain("Both have all 29 items entered and only need Finish.")
    const one = decodeURIComponent(screen.getAllByRole("link", { name: "Text" })[0].getAttribute("href")!)
    expect(one.startsWith("sms:?body=")).toBe(true)
    expect(one).toContain("Your inventory is entered. Tap Finish to send it: https://example.test/checks/s_gl/inventory")
    expect(one).toContain("Su inventario ya está anotado. Toque Terminar para guardarlo: https://example.test/checks/s_gl/inventory")
    const both = decodeURIComponent(hrefOf("Text both: tap Finish")!)
    expect(both).toContain("checks/s_gl/inventory")
    expect(both).toContain("checks/s_vn/inventory")
    expect(screen.getAllByRole("link", { name: "Finish it" })[0].getAttribute("href")).toBe("/dashboard/count/walk?store=s_gl&finish=1")
  })

  it("offers no text and no main button when nothing is waiting on Finish", () => {
    draw("/dashboard/count/week", "", <WeekClient sections={{ week: ready(hx.weekBoard("none started")) }} />)
    expect(screen.queryByRole("link", { name: "Text" })).toBeNull()
    expect(screen.queryByRole("link", { name: /Text both/ })).toBeNull()
    expect(screen.getAllByRole("link", { name: "Start it" })).toHaveLength(3)
  })
})

describe("to order", () => {
  const order = (search: string) => draw("/dashboard/count/orders", search, <OrderClient sections={{ order: ready(hx.orderBoard()) }} />)

  it("groups a store's lines by vendor, with days left in words and no made-up deadline", () => {
    order("store=s_hw")
    expect(text()).toContain("4 items · $204")
    expect(text()).toContain("Out now")
    expect(text()).toContain("3 days left")
    expect(text()).toContain("Order today")
    expect(text()).toContain("By Wed 9 Dec")
    expect(text()).not.toMatch(/cut-?off|by \d+ ?(am|pm)/i)
  })

  it("steps an amount in the order unit and copies the most urgent vendor's order as plain text", async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    order("store=s_hw")
    fireEvent.click(screen.getByRole("button", { name: "One more Fries" }))
    fireEvent.click(screen.getByRole("button", { name: "One less 20 oz cups" }))
    // One case of cups off, one case of fries on: three lines left, and the total follows the amounts.
    expect(text()).toContain("3 items · $204")
    fireEvent.click(screen.getByRole("button", { name: /Copy Sysco order · 2/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(writeText).toHaveBeenCalledWith("Sysco order for Hollywood\n- 7 cases Fries\n- 40 lb Fry oil")
    await waitFor(() => expect(text()).toContain("Copied the Sysco order."))
  })

  it("says so when the copy is refused", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => { throw new Error("denied") }) }, configurable: true })
    order("store=s_hw")
    fireEvent.click(screen.getByRole("button", { name: /Copy Sysco order/ }))
    await waitFor(() => expect(text()).toContain("Couldn't copy it. Try again."))
  })

  it("warns that an empty list is not to be trusted when items were never entered there", () => {
    order("store=s_gl")
    expect(text()).toContain("Glendale has enough of everything")
    expect(text()).toContain("Don’t trust this yet")
    expect(text()).toContain("Its last finished inventory is Sun 8 Nov, 7 of 29 items. 2 items were never entered there, and fries and Mexican Coke now work out below zero.")
    expect(hrefOf("Finish Glendale’s inventory")).toBe("/dashboard/count/walk?store=s_gl&finish=1")
  })

  it("for every store, lists each store with its own answer", () => {
    order("")
    const rows = [...document.querySelectorAll("a.ih-row")]
    expect(rows.map((a) => a.getAttribute("href"))).toEqual(["/dashboard/count/orders?store=s_gl", "/dashboard/count/orders?store=s_hw", "/dashboard/count/orders?store=s_vn"])
    expect(rows[0].textContent).toContain("don't trust this yet")
    expect(rows[1].textContent).toContain("4 items · $204")
    expect(text()).toContain("5 items · $372")
  })
})

describe("waste", () => {
  it("with nothing ever logged, says so and shows no figure", () => {
    draw("/dashboard/count/waste", "", <WasteClient sections={{ waste: ready(hx.wasteBoard()) }} />)
    expect(text()).toContain("No waste logged, ever")
    expect(text()).toContain("Theft and vendor returns are kept apart, never added to waste.")
    expect(text()).not.toMatch(/\$\d/)
    expect(decodeURIComponent(hrefOf("Remind the crew")!)).toContain("When food is thrown out")
  })

  it("with entries, totals the priced ones, by reason and by store, from the rows themselves", () => {
    draw("/dashboard/count/waste", "", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    expect(text()).toContain("$190")
    expect(text()).toContain("thrown out · 6 logs · 1 with no price not included")
    expect(text()).toContain("Went bad")
    expect(text()).toContain("0.5%")
    expect(text()).toContain("mostly went bad")
    fireEvent.click(screen.getByRole("button", { name: "Show all 6 logs" }))
    expect(screen.getAllByRole("button", { name: /^Remove the/ })).toHaveLength(6)
  })

  it("the sheet reads back what it will save, and saves it through the waste log's own action", async () => {
    draw("/dashboard/count/waste", "store=s_hw&log=1", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    const save = () => document.querySelector<HTMLButtonElement>(".ih-foot .ih-btn--pri")!
    expect(save().textContent).toBe("Pick what was thrown out")
    expect(save()).toHaveProperty("disabled", true)
    fireEvent.click(screen.getByRole("button", { name: "Fries" }))
    expect(save().textContent).toBe("Pick why · Fries")
    fireEvent.click(screen.getByRole("button", { name: "Dropped" }))
    fireEvent.click(screen.getByRole("button", { name: "Cases" }))
    fireEvent.click(screen.getByRole("button", { name: "More" }))
    expect(save().textContent).toBe("Save · Fries, dropped, 2 cases")
    fireEvent.click(save())
    await waitFor(() => expect(actions.logWaste).toHaveBeenCalledWith({ storeId: "s_hw", ingredientId: "i_fries", qty: 54, reason: "DROPPED" }))
  })

  it("finds any item on the list by name", () => {
    draw("/dashboard/count/waste", "log=1", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    expect(screen.queryByRole("button", { name: "Fry oil" })).toBeNull()
    fireEvent.change(screen.getByRole("searchbox", { name: "Find any of the 10 items" }), { target: { value: "oil" } })
    expect(screen.getByRole("button", { name: "Fry oil" })).toBeTruthy()
  })
})

describe("bought vs sold", () => {
  const bought = (search: string) => draw("/dashboard/count/bought", search, <BoughtClient sections={{ bought: ready(summaryView({ weeks: 4, unchecked: true })), missing: ready(hx.missingBoard()) }} />)

  it("draws one axis with a bar for the company and each store, and the five biggest items", () => {
    bought("store=s_hw")
    expect(text()).toContain("← Sold more")
    expect(text()).toContain("Bought more →")
    expect(text()).toMatch(/All stores: (bought|sold) \$[\d,]+ more than (sold|bought)/)
    expect(text()).toMatch(/Dashed: 1 unchecked invoice \(\$852\) added/)
    expect(document.querySelectorAll(".ih-item")).toHaveLength(5)
    fireEvent.click(screen.getByRole("button", { name: /^Show all/ }))
    expect(document.querySelectorAll(".ih-item").length).toBeGreaterThan(5)
  })

  it("opens an item's sheet from the address, with a verdict per store and a link to the item", () => {
    bought("item=i0")
    const sheet = screen.getByRole("dialog")
    expect(sheet.textContent).toContain("Ground beef")
    expect(sheet.textContent).toContain("cases, by store")
    expect(sheet.textContent).toMatch(/cases more (came in|were used)|About even/)
    expect(within(sheet).getByRole("link", { name: "Its invoices" }).getAttribute("href")).toBe("/dashboard/ingredients/i0")
  })
})

describe("not accounted for", () => {
  it("keeps short and more-than-expected apart, says how much of the list is compared, and lists three", () => {
    draw("/dashboard/count/missing", "store=s_hw", <MissingClient sections={{ missing: ready(hx.missingBoard()) }} />)
    expect(text()).toContain("Short$1,178on 3 items")
    expect(text()).toContain("More than expected$1,468on other items")
    expect(text()).toContain("Kept apart, never netted.")
    expect(text()).toContain("a wrong number entered")
    expect(text()).toContain("5 of 29 items compared. No waste was logged.")
    expect(text()).toContain("expected 2,886, found 2,160")
    expect(document.querySelectorAll("a.ih-row")).toHaveLength(3)
    fireEvent.click(screen.getByRole("button", { name: "All 5 items" }))
    expect(document.querySelectorAll("a.ih-row")).toHaveLength(5)
  })

  it("gives a store with one inventory no figure, and the way to finish the one waiting", () => {
    draw("/dashboard/count/missing", "store=s_gl", <MissingClient sections={{ missing: ready(hx.missingBoard()) }} />)
    expect(text()).toContain("Can't tell yet")
    expect(text()).toContain("one inventory waiting")
    expect(text()).not.toMatch(/\$\d/)
    // Its own, and under it the other store that cannot be compared either.
    expect(screen.getAllByRole("link", { name: "Finish" }).map((a) => a.getAttribute("href"))).toEqual([
      "/dashboard/count/walk?store=s_gl&finish=1", "/dashboard/count/walk?store=s_vn&finish=1",
    ])
  })
})
