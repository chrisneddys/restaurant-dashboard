// @vitest-environment jsdom
/**
 * Inventory — Summary, as an owner reads it. Pinned here: what the page
 * leads with (four weeks of bought against sold when there are no
 * inventories, the gap when there are two, and no dollar difference at all
 * for a single week without them), the two caveats on the first screen,
 * every unknown said in words (never $0), and the list stopping at five.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import type { ReactNode } from "react"

const nav = vi.hoisted(() => ({ search: "" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/count",
  useSearchParams: () => new URLSearchParams(nav.search),
}))
vi.mock("@/components/counter", () => ({
  useSurfaceHref: () => (h: string) => h,
  usePageChrome: () => {},
  useCounterTransition: () => ({ pending: false }),
  PageHead: ({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) => (
    <header><h1>{title}</h1><p>{sub}</p>{children}</header>
  ),
  SubNav: ({ items }: { items: Array<{ label: string; href: string }> }) => (
    <nav aria-label="Inventory sections">{items.map((i) => <a key={i.href} href={i.href}>{i.label}</a>)}</nav>
  ),
  Section: ({ title, data, children }: { title: string; data: { status: string; data?: unknown }; children: (d: unknown) => ReactNode }) => (
    <section aria-label={title}>{data.status === "ready" ? children(data.data) : null}</section>
  ),
}))

import { SummaryClient } from "@/app/dashboard/(counter)/count/summary-client"
import type { BvsView } from "@/lib/counter/adapters/bought-vs-sold"
import { ready } from "@/lib/counter/section-data"
import { summaryView } from "./fixtures/summary-view"

const show = (v: BvsView) => render(<SummaryClient sections={{ summary: ready(v) }} />)
const head = () => screen.getByLabelText("Bought against sold")
const list = () => screen.getByLabelText("Item by item")

beforeEach(() => {
  nav.search = ""
})
afterEach(cleanup)

describe("Inventory summary", () => {
  it("with no inventories it leads with four weeks of bought against sold, and says it is not what is missing", () => {
    show(summaryView({ weeks: 4, unchecked: true }))
    // Only beef has invoices at both stores: bought 150, sold 120.
    expect(within(head()).getByText("Over the last four weeks the two stores bought $30 more food than they sold. The biggest is Ground beef, $30 more bought than sold. We can't say what went missing until each store has an inventory at the start and end of a week.")).toBeTruthy()
    expect(within(head()).getByText("Bought against sold · 2–29 Nov")).toBeTruthy()
    expect(within(head()).getByText("$30 more")).toBeTruthy()
    expect(within(head()).getByText("$150 bought, $120 sold")).toBeTruthy()
    expect(head().textContent).toContain("This is bought against sold over four weeks, not what is missing. Bought is by the invoice date, so one late delivery can swing a week by hundreds of dollars.")
    // The two caveats, on the first screen, with the store named.
    expect(head().textContent).toContain("Glendale is missing invoices for 8 items, so those aren't included. Staff meals, comps and remakes aren't recorded, so they are part of any gap.")
    expect(head().textContent).toContain("For the items on this list, 1 invoice waiting to be checked ($852 of them) and 1 rejected ($1,787 of them) are left out.")
    // On the row: week by week, where the difference sits, and the rejected bill. Nothing explains it away.
    const beef = within(list()).getByText("Ground beef").closest("tr")!
    expect(within(beef).getByText("Bought 0, 0, 0, 15 cases · sold 12, 12, 12, 12. A rejected invoice for it (Premier Meat Company, 19 Nov) is left out.")).toBeTruthy()
    // The four weeks come first in the week tabs.
    expect(within(head()).getAllByRole("link").map((a) => a.textContent)).toEqual(["Last 4 weeks", "This week", "23–29 Nov", "All stores", "Glendale", "Hollywood"])
  })

  it("a single week with no inventories shows bought and sold and no dollar difference anywhere", () => {
    show(summaryView({ weeks: 1 }))
    expect(head().textContent).toContain("In the week of 23–29 Nov there is no difference to show for the two stores: one week of invoices against one week of sales is mostly delivery dates.")
    expect(head().textContent).toContain("Bought is by the invoice date")
    const beef = within(list()).getByText("Ground beef").closest("tr")!
    expect(within(beef).getByText("Bought 15 cases, sold 12 cases.")).toBeTruthy()
    expect(within(beef).getByText("Not yet")).toBeTruthy()
    // No figure in dollars on the page at all: not in the head, the list or the stores.
    expect(head().textContent).not.toContain("$")
    expect(list().textContent).not.toContain("$")
    cleanup()
    nav.search = "view=stores"
    show(summaryView({ weeks: 1 }))
    expect(list().textContent).toContain("Hollywood")
    expect(list().textContent).not.toContain("$")
  })

  it("lists five items, then all of them, and says an unknown in words", () => {
    show(summaryView({ weeks: 4 }))
    expect(within(list()).getAllByRole("row")).toHaveLength(1 + 5)
    fireEvent.click(within(list()).getByRole("button", { name: "Show all 10" }))
    expect(within(list()).getAllByRole("row")).toHaveLength(1 + 10)
    const rolls = within(list()).getByText("Potato rolls").closest("tr")!
    expect(within(rolls).getByText("Can't tell")).toBeTruthy()
    expect(within(rolls).getByText("Sold 12 cases. No invoices on file for Glendale, so what the company bought is not complete.")).toBeTruthy()
    const paper = within(list()).getByText("Patty paper").closest("tr")!
    expect(within(paper).getByText("No recipe uses it yet, so there is nothing sold to compare.")).toBeTruthy()
    expect(list().textContent).not.toContain("$0")
  })

  it("by store: what each covers, and why they do not add up to the top", () => {
    show(summaryView({ weeks: 4 }))
    // One list at a time: the stores are the same block's second view.
    expect(within(list()).getByRole("link", { name: "By store" }).getAttribute("href")).toBe("/dashboard/count?view=stores")
    cleanup()
    nav.search = "view=stores"
    show(summaryView({ weeks: 4 }))
    const stores = list()
    const hw = within(stores).getByText("Hollywood").closest("tr")!
    expect(within(hw).getByText("Bought $1,090, sold $480, over this store's 9 items.")).toBeTruthy()
    expect(within(hw).getByText("$610 more")).toBeTruthy()
    expect(within(stores).getByRole("link", { name: "Glendale" }).getAttribute("href")).toBe("/dashboard/count?store=s_gl")
    expect(within(stores).getByText("These do not add up to the figure at the top: it covers only the 1 item every store has invoices for.")).toBeTruthy()
    // A past span is not the place to chase this week's inventory.
    expect(document.body.textContent).not.toContain("This week's inventory is not in")
    const needs = screen.getByLabelText("Needs you")
    expect(within(needs).getByText("Invoices are missing, so bought is not complete")).toBeTruthy()
    // Kitchen names, the first four, and the rest one tap away.
    expect(needs.textContent).toContain("Glendale: Potato rolls, Fries, House sauce, Lettuce and 2 more.")
    fireEvent.click(within(needs).getByRole("button", { name: "Show all" }))
    expect(needs.textContent).toContain("Glendale: Potato rolls, Fries, House sauce, Lettuce, Tomatoes, Onions.")
    expect(within(needs).getByText("Some boxes have no size, so part of a shelf is not in the inventory")).toBeTruthy()
  })

  it("this week on screen: each store's inventory, who did it, and the way to do the one that is not in", () => {
    nav.search = "view=stores"
    show(summaryView({ weeks: 1, thisWeek: true }))
    const stores = list()
    expect(stores.textContent).toContain("Done Mon 30 Nov by Maria.")
    expect(stores.textContent).toContain("This week's inventory is not in.")
    const needs = screen.getByLabelText("Needs you")
    expect(within(needs).getByText("This week's inventory is not in at Glendale")).toBeTruthy()
    expect(within(needs).getByRole("link", { name: "Do Glendale's inventory" }).getAttribute("href")).toBe("/dashboard/count/walk?store=s_gl")
  })

  it("a store with an inventory at both ends shows the gap in dollars, ranked", () => {
    nav.search = "store=s_hw&week=2026-11-23"
    show(summaryView({ weeks: 1, inventories: true }))
    expect(within(head()).getByText("Used against sold · 23–29 Nov")).toBeTruthy()
    expect(head().textContent).toContain("In the week of 23–29 Nov Hollywood used $690 more food than it sold, over the 9 items with an inventory at the start and end. The biggest is Soft serve mix, $130 more used than sold.")
    // With both inventories in, the delivery-date warning has nothing to warn about.
    expect(head().textContent).not.toContain("Bought is by the invoice date")
    expect(head().textContent).toContain("Staff meals, comps and remakes aren't recorded, so they are part of any gap.")
    // "By store" is the company's view; one store's page does not offer it.
    expect(within(list()).queryByRole("link", { name: "By store" })).toBeNull()
    expect(within(list()).getAllByRole("row")[1].textContent).toContain("Soft serve mix")
    fireEvent.click(within(list()).getByRole("button", { name: "Show all 10" }))
    const beef = within(list()).getByText("Ground beef").closest("tr")!
    // 40 + 100 − 30 = 110 used, 60 sold.
    expect(within(beef).getByText("Bought 10 cases, shelf went from 4 cases to 3 cases, sold 6 cases.")).toBeTruthy()
    expect(within(beef).getByText("$50 more")).toBeTruthy()
    // The week rides along on the week links; the store is the shell's to pick.
    expect(within(head()).getByRole("link", { name: "Last 4 weeks" }).getAttribute("href")).toBe("/dashboard/count?week=4w&store=s_hw")
    expect(screen.getByLabelText("Needs you").textContent).not.toContain("Glendale")
  })

  it("says how it is worked out, what was left out of sold, and the halal add-ons rung", () => {
    show(summaryView({ weeks: 4 }))
    const how = screen.getByLabelText("How this is worked out")
    expect(how.textContent).toContain("3 items sold have no recipe linked and 39 add-ons have no recipe linked, so they are not in sold.")
    expect(how.textContent).toContain("83 items on cancelled orders are left out.")
    expect(how.textContent).toContain("Halal add-ons rung: 34 at Hollywood and 16 at Glendale. They are not turned into halal beef yet")
  })
})
