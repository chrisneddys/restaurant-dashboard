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
import { loading, ready } from "@/lib/counter/section-data"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"
import { WeekClient } from "@/app/dashboard/(counter)/count/week/week-client"
import { OrderClient } from "@/app/dashboard/(counter)/count/orders/order-client"
import { WasteClient } from "@/app/dashboard/(counter)/count/waste/waste-client"
import { BoughtClient } from "@/app/dashboard/(counter)/count/bought/bought-client"
import { MissingClient } from "@/app/dashboard/(counter)/count/missing/missing-client"
import { pairTotals } from "@/lib/counter/inventory-home"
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
    expect(lines[0].textContent).toContain("Glendale can't tell until it's finished · Van Nuys can't tell yet")
    // No "how sure" tag on To order: the line says which store can't tell instead.
    expect(lines[0].textContent).not.toMatch(/Rough figure|Can't tell yet/)
    expect(lines[2].textContent).toContain("$816 short · Hollywood")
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
    expect(text()).toContain("$816 short")
    expect(text()).not.toContain("short · Hollywood")
  })

  it("with one store left, the button opens that store's inventory at its last step", () => {
    const board = hx.weekBoard("part entered")
    home("", { week: ready({ ...board, stores: board.stores.map((s) => (s.id === "s_gl" ? { ...s, entered: 29 } : { ...s, state: "finished" as const })) }) })
    expect(text()).toContain("Do first: Glendale is entered, not finished.")
    expect(hrefOf("Finish it")).toBe("/dashboard/count/walk?store=s_gl&finish=1")
  })

  it("keeps the Do first line's place when every store is in, and says so", () => {
    home("", { week: ready(hx.weekBoard("all done")) })
    expect(text()).not.toContain("Do first:")
    expect(text()).toContain("Nothing to do first: every store’s inventory is in.")
  })

  it("while loading shows the store names, the four lines by name and a place for Do first", () => {
    draw("/dashboard/count", "", <HomeClient sections={{ week: loading(), order: loading(), bought: loading(), missing: loading(), waste: loading() }} />)
    expect([...document.querySelectorAll(".ih-tile")].map((t) => t.textContent)).toEqual(["Glendale", "Hollywood", "Van Nuys"])
    expect(document.querySelectorAll(".ih-first")).toHaveLength(1)
    const list = screen.getByRole("list", { name: "What the inventory says" })
    expect(within(list).getAllByRole("listitem")).toHaveLength(4)
    // A list holds list items and nothing with a role of its own between them.
    expect(list.querySelector("[role=status]")).toBeNull()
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
      const bar = within(screen.getByRole("navigation", { name: "Store" }))
      expect(bar.getAllByRole("link").map((a) => a.querySelector(".ih-sbar__n")?.textContent)).toEqual(["5", "", "4", "1"])
      // Glendale's empty list is not to be trusted: not "0" but the "can't tell" mark, and the words in its name.
      expect(bar.getAllByRole("link")[1].querySelector(".cu-sure--cant")).not.toBeNull()
      expect(bar.getByRole("link", { name: /^Glendale\W*can.t tell yet$/ })).toBeTruthy()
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
    expect(one).toContain("Su inventario ya está anotado. Toque Terminar para enviarlo: https://example.test/checks/s_gl/inventory")
    // One message for both, each store named beside its own link, once per language.
    const both = decodeURIComponent(hrefOf("Text both: tap Finish")!)
    expect(both.match(/Glendale: https:\/\/example\.test\/checks\/s_gl\/inventory/g)).toHaveLength(2)
    expect(both.match(/Van Nuys: https:\/\/example\.test\/checks\/s_vn\/inventory/g)).toHaveLength(2)
    expect(both).toContain("Tap Finish to send it.")
    expect(both).toContain("Toque Terminar para enviarlo.")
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
    // No day to order by anywhere: only what the shelf says.
    expect(text()).toContain("Individual FoodService\u00a0·\u00a0$85 days left")
    // The biggest order first: Sysco's is the main button, the other vendor's a button of its own.
    expect([...document.querySelectorAll(".ih-vhead__name b")].map((b) => b.textContent)).toEqual(["Sysco", "Individual FoodService"])
    expect(screen.getByRole("button", { name: "Copy Individual FoodService order" })).toBeTruthy()
    expect(text()).not.toMatch(/cut-?off|by \d+ ?(am|pm)|\bBy (Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|\b\d+ Dec\b/i)
    // Finished today with every item: no warning on it.
    expect(text()).not.toContain("Don’t trust this yet")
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
    // Not good news: no tick, no "has enough", the warning leads.
    expect(text()).not.toContain("has enough of everything")
    expect(document.querySelector(".ih-empty__tick")).toBeNull()
    expect(text()).toContain("Can’t tell what Glendale needs yet")
    expect(text()).toContain("Don’t trust this yet")
    expect(text()).toContain("Its last finished inventory is Sun 8 Nov, 7 of 29 items. 2 of the 29 items have never been on a finished inventory there, and fries and Mexican Coke now work out below zero.")
    expect(hrefOf("Finish Glendale’s inventory")).toBe("/dashboard/count/walk?store=s_gl&finish=1")
  })

  it("carries the same warning on a store's own screen when it has lines to order from an old inventory", () => {
    order("store=s_vn")
    expect(text()).toContain("1 item · $168")
    expect(text()).toContain("Don’t trust this yet")
    expect(text()).toContain("It has no finished inventory yet.")
  })

  it("gives the tick only to a store whose empty list can be trusted", () => {
    draw("/dashboard/count/orders", "store=s_hw", <OrderClient sections={{ order: ready(hx.orderBoard("nothing")) }} />)
    expect(text()).toContain("Hollywood has enough of everything")
    expect(document.querySelector(".ih-empty__tick")).not.toBeNull()
    expect(text()).not.toContain("Don’t trust this yet")
  })

  it("for every store, lists each store with its own answer", () => {
    order("")
    const rows = [...document.querySelectorAll("a.ih-row")]
    expect(rows.map((a) => a.getAttribute("href"))).toEqual(["/dashboard/count/orders?store=s_gl", "/dashboard/count/orders?store=s_hw", "/dashboard/count/orders?store=s_vn"])
    expect(rows[0].textContent).toContain("Can't tell until it's finished")
    expect(rows[1].textContent).toContain("4 items · $204 · from today's inventory")
    expect(rows[2].textContent).toContain("1 item · $168 · may be short")
    expect(text()).toContain("5 items · $372")
    // The total is only the stores that can tell, and says so.
    expect(text()).toContain("Hollywood only")
  })
})

describe("waste", () => {
  it("with nothing ever logged, says so and shows no figure", () => {
    draw("/dashboard/count/waste", "", <WasteClient sections={{ waste: ready(hx.wasteBoard()) }} />)
    expect(text()).toContain("No waste logged, ever")
    expect(text()).toContain("Theft and vendor returns aren’t waste, so they aren’t logged here.")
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
    expect(screen.getAllByRole("button", { name: /^Undo the/ })).toHaveLength(6)
  })

  it("Undo on a log asks first, on the row: one tap removes nothing", async () => {
    actions.deleteWaste.mockClear()
    draw("/dashboard/count/waste", "", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    fireEvent.click(screen.getByRole("button", { name: "Show all 6 logs" }))
    fireEvent.click(screen.getByRole("button", { name: "Undo the Lettuce log" }))
    expect(actions.deleteWaste).not.toHaveBeenCalled()
    expect(screen.getByRole("group", { name: /^Remove the Lettuce log, 2 lb/ })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }))
    expect(actions.deleteWaste).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Undo the Lettuce log" }))
    fireEvent.click(screen.getByRole("button", { name: "Remove it" }))
    await waitFor(() => expect(actions.deleteWaste).toHaveBeenCalledWith("w1"))
  })

  it("with All picked the sheet picks no store for you: Save is off until you do, and then names it", async () => {
    draw("/dashboard/count/waste", "log=1", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    const save = () => document.querySelector<HTMLButtonElement>(".ih-foot .ih-btn--pri")!
    const store = screen.getByRole("combobox") as HTMLSelectElement
    expect(store.value).toBe("")
    fireEvent.click(screen.getByRole("button", { name: "Fries" }))
    fireEvent.click(screen.getByRole("button", { name: "Went bad" }))
    expect(save().textContent).toBe("Pick a store first")
    expect(save()).toHaveProperty("disabled", true)
    fireEvent.click(save())
    expect(actions.logWaste).not.toHaveBeenCalled()
    fireEvent.change(store, { target: { value: "s_vn" } })
    expect(save().textContent).toBe("Save · Van Nuys · Fries, went bad, 1 lb")
    fireEvent.click(save())
    await waitFor(() => expect(actions.logWaste).toHaveBeenCalledWith({ storeId: "s_vn", ingredientId: "i_fries", qty: 1, reason: "EXPIRY" }))
    // The screen then says what was saved and where, with the way to take it back beside it.
    await waitFor(() => expect(text()).toContain("Saved at Van Nuys: Fries, went bad, 1 lb."))
    actions.deleteWaste.mockClear()
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(actions.deleteWaste).toHaveBeenCalledWith("w_new"))
    await waitFor(() => expect(text()).toContain("Removed. Fries, went bad, 1 lb at Van Nuys is no longer in the log."))
  })

  it("a save that never reaches the server says so, with the entry still in the sheet", async () => {
    actions.logWaste.mockRejectedValueOnce(new Error("Failed to fetch"))
    draw("/dashboard/count/waste", "store=s_hw&log=1", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    const save = () => document.querySelector<HTMLButtonElement>(".ih-foot .ih-btn--pri")!
    fireEvent.click(screen.getByRole("button", { name: "Fries" }))
    fireEvent.click(screen.getByRole("button", { name: "Went bad" }))
    fireEvent.click(save())
    await waitFor(() => expect(screen.getByRole("dialog").querySelector(".ih-status")!.textContent).toBe("That didn't save. Try again."))
    // Nothing was lost: the sheet is open with the same entry, ready for the next tap.
    expect(screen.getByRole("button", { name: "Fries" }).getAttribute("aria-pressed")).toBe("true")
    expect(save().textContent).toBe("Save · Hollywood · Fries, went bad, 1 lb")
    expect(text()).not.toContain("Saved at")
    fireEvent.click(save())
    await waitFor(() => expect(text()).toContain("Saved at Hollywood: Fries, went bad, 1 lb."))
  })

  it("an Undo that never reaches the server says so, and the entry and its Undo stay", async () => {
    draw("/dashboard/count/waste", "store=s_hw&log=1", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    fireEvent.click(screen.getByRole("button", { name: "Fries" }))
    fireEvent.click(screen.getByRole("button", { name: "Went bad" }))
    fireEvent.click(document.querySelector<HTMLButtonElement>(".ih-foot .ih-btn--pri")!)
    await waitFor(() => expect(text()).toContain("Saved at Hollywood: Fries, went bad, 1 lb."))
    actions.deleteWaste.mockRejectedValueOnce(new Error("Failed to fetch"))
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(text()).toContain("That didn't save. Try again."))
    expect(text()).toContain("Saved at Hollywood")
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy()
  })

  it("an Undo on a listed log that never reaches the server says so", async () => {
    draw("/dashboard/count/waste", "", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    fireEvent.click(screen.getByRole("button", { name: "Show all 6 logs" }))
    actions.deleteWaste.mockRejectedValueOnce(new Error("Failed to fetch"))
    fireEvent.click(screen.getByRole("button", { name: "Undo the Lettuce log" }))
    fireEvent.click(screen.getByRole("button", { name: "Remove it" }))
    await waitFor(() => expect(text()).toContain("That didn't save. Try again."))
    expect(screen.getByRole("button", { name: "Undo the Lettuce log" })).toBeTruthy()
  })

  it("the sheet reads back what it will save, and saves it through the waste log's own action", async () => {
    draw("/dashboard/count/waste", "store=s_hw&log=1", <WasteClient sections={{ waste: ready(hx.wasteBoard("logged")) }} />)
    const save = () => document.querySelector<HTMLButtonElement>(".ih-foot .ih-btn--pri")!
    expect(save().textContent).toBe("Pick what was thrown out · Hollywood")
    expect(save()).toHaveProperty("disabled", true)
    fireEvent.click(screen.getByRole("button", { name: "Fries" }))
    expect(save().textContent).toBe("Pick why · Hollywood · Fries")
    // Only what was thrown out: theft and a vendor return are not waste, as the Waste page says.
    expect(screen.queryByRole("button", { name: "Theft" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Sent back" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Dropped" }))
    fireEvent.click(screen.getByRole("button", { name: "Cases" }))
    fireEvent.click(screen.getByRole("button", { name: "More" }))
    expect(save().textContent).toBe("Save · Hollywood · Fries, dropped, 2 cases")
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
    expect(text()).toMatch(/1 unchecked invoice \(\$852\) included, so the figures on it are rough/)
    // The first list holds only rows with a figure, at most five; the others are counted in a line under it.
    const first = [...document.querySelectorAll(".ih-item")]
    expect(first.length).toBeLessThanOrEqual(5)
    expect(first.every((b) => /\$[\d,]+/.test(b.textContent ?? ""))).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: /^Show all/ }))
    expect(document.querySelectorAll(".ih-item").length).toBeGreaterThan(5)
  })

  it("lists rows with a figure before rows marked invoices missing, and says how many are marked", () => {
    for (const q of ["", "store=s_hw", "store=s_gl"]) {
      cleanup()
      bought(q)
      fireEvent.click(screen.getByRole("button", { name: /^Show all/ }))
      const says = [...document.querySelectorAll(".ih-item")].map((b) => (b.textContent ?? "").includes("invoices missing"))
      const firstMarked = says.indexOf(true)
      if (firstMarked >= 0) {
        expect(says.slice(firstMarked).every(Boolean)).toBe(true)
        expect(text()).toMatch(/\d+ rows? (is|are) marked “invoices missing”/)
      }
    }
  })

  it("opens an item's sheet from the address, with a verdict per store and a link to the item", () => {
    bought("item=i0")
    const sheet = screen.getByRole("dialog")
    expect(sheet.textContent).toContain("Ground beef")
    expect(sheet.textContent).toContain("cases, by store")
    expect(sheet.textContent).toMatch(/cases more (came in|were used)|About even|No invoice on file/)
    expect(within(sheet).getByRole("link", { name: "Ground beef invoices" }).getAttribute("href")).toBe("/dashboard/ingredients/i0")
  })

  it("opens the item's sheet on the picked store's own figure, the other stores below for comparison", () => {
    bought("item=i0&store=s_hw")
    const sheet = screen.getByRole("dialog")
    const head = sheet.querySelector(".ih-t14")!.textContent!
    expect(head.startsWith("Hollywood: ")).toBe(true)
    expect(sheet.textContent).toContain("Other stores, for comparison")
    const looks = [...sheet.querySelectorAll(".ih-look")].map((l) => l.querySelector(".ih-look__top b")!.textContent)
    expect(looks[0]).toBe("Hollywood")
  })

  it("with All picked, the sheet leads with all stores, as before", () => {
    bought("item=i0")
    const sheet = screen.getByRole("dialog")
    expect(sheet.querySelector(".ih-t14")!.textContent!.startsWith("All stores: ")).toBe(true)
    expect(sheet.textContent).not.toContain("Other stores, for comparison")
  })

  it("keeps the picked store on the way to the item's invoices", () => {
    bought("item=i0&store=s_hw")
    expect(within(screen.getByRole("dialog")).getByRole("link", { name: "Ground beef invoices" }).getAttribute("href")).toBe("/dashboard/ingredients/i0?store=s_hw")
  })

  it("says why the bars do not add up, naming only the store whose set of items differs", () => {
    bought("")
    expect(text()).toContain("The bars don't add up: all stores covers only the 1 item every store has invoices for, while Hollywood's covers 9. Glendale's covers the same 1.")
  })
})

describe("not accounted for", () => {
  it("keeps short and more-than-expected apart, says how much of the list is compared, and lists three", () => {
    draw("/dashboard/count/missing", "store=s_hw", <MissingClient sections={{ missing: ready(hx.missingBoard()) }} />)
    expect(text()).toContain("Short$816on 3 items")
    expect(text()).toContain("More than expected$1,468on other items")
    expect(text()).toContain("Kept apart, never netted.")
    expect(text()).toContain("a wrong number or an invoice not in yet")
    // The same count as the list's "All 6 items", with the one it can't do the sum for said apart.
    expect(text()).toContain("6 of 29 items on both inventories (1 can't be worked out). No waste was logged.")
    // The stores that can't be compared yet keep their card on this store's screen, with the way to finish them.
    expect(document.querySelector(".ih-first")!.textContent).toContain("Glendale and Van Nuys")
    expect(text()).toContain("expected 2,886, found 2,160")
    expect(document.querySelectorAll("a.ih-row")).toHaveLength(3)
    fireEvent.click(screen.getByRole("button", { name: "All 6 items" }))
    const rows = [...document.querySelectorAll("a.ih-row")]
    expect(rows).toHaveLength(6)
    // The one the app cannot do the sum for is last, with no amount and no negative "expected".
    expect(rows[5].textContent).toBe("220 oz lidscan't tell: more was used than the app knows came innot in either figure")
    expect(text()).not.toMatch(/expected −|expected -/)
  })

  it("says a row's expected amount is after trim, marks trim not measured in a dashed tag, and tags a rough row", () => {
    const board = hx.missingBoard()
    const pair = board.stores.find((s) => s.id === hx.HW)!.pair!
    pair.rows[0] = { ...pair.rows[0], unit: "lb", trim: { state: "measured", qty: 120 }, rough: true }
    draw("/dashboard/count/missing", "store=s_hw", <MissingClient sections={{ missing: ready(board) }} />)
    const rows = [...document.querySelectorAll("a.ih-row")]
    expect(rows[0].textContent).toContain("expected 2,886 lb after trim, found 2,160 lb")
    expect(rows[0].textContent).toContain("Rough figure")
    expect(rows[0].querySelector(".ih-flow-tag")).toBeNull()
    // Sprite syrup sells, but trim can't come off syrup: no tag, its working as before.
    const sprite = rows.find((r) => r.textContent!.includes("Sprite syrup"))!
    expect(sprite.querySelector(".ih-flow-tag")).toBeNull()
    expect(sprite.textContent).toContain("expected 4.6 gal, found 0 gal")
    expect(sprite.textContent).not.toContain("Rough figure")
  })

  it("puts trim not measured in place of the working, only where trim can come off", () => {
    const board = hx.missingBoard()
    const pair = board.stores.find((s) => s.id === hx.HW)!.pair!
    pair.rows[1] = { ...pair.rows[1], name: "Onions", linked: true, sold: 40, trimApplies: true, rough: true }
    draw("/dashboard/count/missing", "store=s_hw", <MissingClient sections={{ missing: ready(board) }} />)
    const onions = [...document.querySelectorAll("a.ih-row")].find((r) => r.textContent!.includes("Onions"))!
    expect(onions.querySelector(".ih-flow-tag")!.textContent).toBe("Trim not measured")
    expect(onions.textContent).toContain("none taken off")
    expect(onions.textContent).toContain("Rough figure")
    expect(onions.textContent).not.toContain("expected")
  })

  it("never says $0 short: a store with nothing short says none, of how many compared", () => {
    const board = hx.missingBoard()
    const hw = board.stores.find((s) => s.id === hx.HW)!
    const rows = hw.pair!.rows.filter((r) => r.untold || (r.dollars ?? 0) < 0)
    hw.pair = { ...hw.pair!, rows, ...pairTotals(rows) }
    draw("/dashboard/count/missing", "store=s_hw", <MissingClient sections={{ missing: ready(board) }} />)
    expect(text()).toContain("ShortNoneof 1 compared · 1 can't tell")
    expect(text()).not.toContain("$0")
    cleanup()
    draw("/dashboard/count/missing", "", <MissingClient sections={{ missing: ready(board) }} />)
    expect(text()).toContain("None short of 1 compared · 1 can't tell · Hollywood")
    expect(text()).not.toContain("$0")
  })

  it("keeps the picked store on the links out", () => {
    draw("/dashboard/count/missing", "store=s_hw", <MissingClient sections={{ missing: ready(hx.missingBoard()) }} />)
    expect(hrefOf("Past inventories")).toBe("/dashboard/operations/inventory/counts?store=s_hw")
    expect(hrefOf("Sizes and list")).toBe("/dashboard/count/setup?store=s_hw")
  })

  it("gives a store with one inventory no figure, and the way to finish the one waiting", () => {
    draw("/dashboard/count/missing", "store=s_gl", <MissingClient sections={{ missing: ready(hx.missingBoard()) }} />)
    expect(text()).toContain("Can't tell yet")
    expect(text()).toContain("one inventory waiting")
    expect(text()).not.toMatch(/\$\d/)
    // The picked store and no other.
    expect(text()).not.toContain("Van Nuys·")
    expect(document.querySelector(".ih-first")!.textContent).not.toContain("Van Nuys")
    expect(screen.getAllByRole("link", { name: "Finish" }).map((a) => a.getAttribute("href"))).toEqual(["/dashboard/count/walk?store=s_gl&finish=1"])
  })
})
