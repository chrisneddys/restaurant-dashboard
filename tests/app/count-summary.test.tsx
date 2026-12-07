// @vitest-environment jsdom
/**
 * Inventory — Summary, as an owner reads it. Pinned here: the answer and the
 * one number, every unknown said in words (never $0), the list stopping at
 * six, each store's count for the week with the way to the count, and the
 * store picked from the link.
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
import { buildSpan, type BillLine, type CountMark, type ItemInfo } from "@/lib/counter/bought-vs-sold"
import type { BvsView } from "@/lib/counter/adapters/bought-vs-sold"
import { ready } from "@/lib/counter/section-data"

const FROM = new Date("2026-11-23T12:00:00Z")
const TO = new Date("2026-11-30T12:00:00Z")
const NOW = new Date("2026-12-02T20:00:00Z")
const HW = "s_hw"
const GL = "s_gl"

const names = ["Ground beef", "Potato rolls", "Fries", "House sauce", "Lettuce", "Tomatoes", "Onions", "Butter", "Soft serve mix", "Patty paper"]
const items: ItemInfo[] = names.map((name, i) => ({
  ingredientId: `i${i}`, rawName: name.toLowerCase(), name, unit: "each", cost: name === "Butter" ? null : 1,
  layers: [{ label: "Cases", qty: 10, of: "each", per: 10 }],
}))

function view(over: { counts?: CountMark[]; thisWeek?: BvsView["thisWeek"] } = {}): BvsView {
  const bills: BillLine[] = [
    // Hollywood has bills for everything; Glendale only for beef.
    ...items.map((it, i) => ({ storeId: HW, ingredientId: it.ingredientId, day: "2026-11-24", qty: 100 + i * 10, spend: 100 })),
    { storeId: GL, ingredientId: "i0", day: "2026-11-25", qty: 50, spend: 50 },
  ]
  const span = buildSpan({
    items, stores: [{ id: GL, name: "Glendale" }, { id: HW, name: "Hollywood" }], from: FROM, to: TO,
    before: new Date("2026-11-16T12:00:00Z"), now: NOW, counts: over.counts ?? [], bills,
    hasRecipe: new Set(items.slice(0, 9).map((i) => i.ingredientId)),
    use: () => new Map(items.map((it) => [it.ingredientId, 60])),
  })
  return {
    weeks: [
      { key: "2026-11-30", label: "This week", inProgress: true },
      { key: "2026-11-23", label: "23–29 Nov", inProgress: false },
      { key: "4w", label: "Last 4 weeks", inProgress: false },
    ],
    week: "2026-11-23",
    label: "23–29 Nov",
    inProgress: false,
    company: span.company,
    stores: span.stores,
    thisWeek: over.thisWeek ?? [{ id: GL, name: "Glendale", count: null }, { id: HW, name: "Hollywood", count: { id: "c9", at: "2026-12-01T07:10:00.000Z", by: "Maria" } }],
    before: { label: "16–22 Nov", basisDollars: { all: 10, [GL]: null, [HW]: 300 } },
    unlinkedItems: 3,
    unlinkedAddOns: 39,
    canceledItems: 83,
    gaps: [
      { storeId: GL, text: "Glendale has no bills on file for potato rolls and fries, so what it bought of them is not known." },
      { storeId: HW, text: "Hollywood: some boxes of lettuce have no size yet, so part of that shelf is not in the count." },
    ],
  }
}

const show = (v: BvsView) => render(<SummaryClient sections={{ summary: ready(v) }} />)

beforeEach(() => {
  nav.search = ""
})
afterEach(cleanup)

describe("Inventory summary", () => {
  it("opens on the company: the sentence, the one number, and what it could check", () => {
    show(view())
    // Only beef has bills at both stores: bought 150, sold 120.
    expect(screen.getByText("In the week of 23–29 Nov, the 2 stores together bought $30 more than the orders needed, over the 1 item that can be checked. The shelves were not counted at both ends, so some of that may still be on the shelf.")).toBeTruthy()
    const head = screen.getByLabelText("Bought versus sold")
    expect(within(head).getByText("Bought but not sold · 23–29 Nov")).toBeTruthy()
    expect(within(head).getByText("$30")).toBeTruthy()
    expect(within(head).getByText("$20 more")).toBeTruthy()
    expect(within(head).getByText("than 16–22 Nov")).toBeTruthy()
    expect(within(head).getByText("Can check 1 of 10 items")).toBeTruthy()
    expect(within(head).getByText("Shelf change not counted")).toBeTruthy()
    expect(within(head).getByText("8 with no bills on file, 1 with no recipe")).toBeTruthy()
  })

  it("lists six items, then all of them, and says an unknown in words", () => {
    show(view())
    const list = screen.getByLabelText("Every item, biggest first")
    expect(within(list).getAllByRole("row")).toHaveLength(1 + 6)
    fireEvent.click(within(list).getByRole("button", { name: "Show all 10" }))
    expect(within(list).getAllByRole("row")).toHaveLength(1 + 10)
    const rolls = within(list).getByText("Potato rolls").closest("tr")!
    expect(within(rolls).getByText("Can't tell yet")).toBeTruthy()
    expect(within(rolls).getByText("No bills on file for Glendale, so what the company bought is not complete.")).toBeTruthy()
    expect(within(rolls).getByText("Sold 12 cases")).toBeTruthy()
    const paper = within(list).getByText("Patty paper").closest("tr")!
    expect(within(paper).getByText("No recipe uses it yet, so there is nothing sold to compare.")).toBeTruthy()
    expect(list.textContent).not.toContain("$0")
    expect(within(list).getByText("Staff meals, free food and remakes are not recorded yet, so they are inside the gap.")).toBeTruthy()
  })

  it("shows each store's count for this week, and the way to count the one that is not in", () => {
    show(view())
    const stores = screen.getByLabelText("Stores")
    expect(within(stores).getByText("This week's count is in")).toBeTruthy()
    expect(within(stores).getByText("This week's count is not in")).toBeTruthy()
    expect(stores.textContent).toContain("by Maria")
    expect(within(stores).getByRole("link", { name: /Glendale/ }).getAttribute("href")).toBe("/dashboard/count?store=s_gl")
    const needs = screen.getByLabelText("Needs you")
    expect(within(needs).getByText("This week's count is not in at Glendale")).toBeTruthy()
    expect(within(needs).getByRole("link", { name: "Count Glendale" }).getAttribute("href")).toBe("/dashboard/count/walk?store=s_gl")
    expect(within(needs).getByText("Bills are missing, so bought is not complete")).toBeTruthy()
    expect(within(needs).getByText("Some boxes have no size, so part of a shelf is not in the count")).toBeTruthy()
  })

  it("a store picked in the link shows that store, cut at its counts when it has both", () => {
    nav.search = "store=s_hw&week=2026-11-23"
    const line = (qty: number) => new Map(items.map((i) => [i.ingredientId, { qty, whole: true }]))
    show(view({
      counts: [
        { id: "c0", storeId: HW, at: new Date("2026-11-23T08:30:00Z"), by: "Chris", lines: line(40) },
        { id: "c1", storeId: HW, at: new Date("2026-11-30T08:10:00Z"), by: "Maria", lines: line(30) },
      ],
    }))
    const head = screen.getByLabelText("Bought versus sold")
    expect(within(head).getByText("Used but not sold · 23–29 Nov")).toBeTruthy()
    expect(head.textContent).toContain("Hollywood used $")
    expect(within(head).getByText("9 counted at both ends")).toBeTruthy()
    // The stores block is the company's; a store's page does not repeat it.
    expect(screen.getByLabelText("Stores").textContent).toBe("")
    const list = screen.getByLabelText("Every item, biggest first")
    fireEvent.click(within(list).getByRole("button", { name: "Show all 10" }))
    const beef = within(list).getByText("Ground beef").closest("tr")!
    // 40 + 100 − 30 = 110 used, 60 sold.
    expect(within(beef).getByText("Bought 10 cases, shelf went from 4 cases to 3 cases, sold 6 cases")).toBeTruthy()
    expect(within(beef).getByText("Used 5 cases more than sold")).toBeTruthy()
    // Week and store ride along on the tab links.
    expect(within(head).getByRole("link", { name: "Last 4 weeks" }).getAttribute("href")).toBe("/dashboard/count?week=4w&store=s_hw")
    expect(within(head).getByRole("link", { name: "All stores" }).getAttribute("href")).toBe("/dashboard/count?week=2026-11-23")
    // Glendale's missing bills are not this store's to fix.
    expect(screen.getByLabelText("Needs you").textContent).not.toContain("Glendale")
  })

  it("with nothing to compare there is no number, and it says why", () => {
    nav.search = "store=s_gl"
    const v = view()
    v.stores[0] = { ...v.stores[0], rows: v.stores[0].rows.filter((r) => r.ingredientId !== "i0") }
    v.stores[0].totals = { ...v.stores[0].totals, checked: 0, basisDollars: null, boughtDollars: null, soldDollars: null }
    show(v)
    const head = screen.getByLabelText("Bought versus sold")
    expect(head.textContent).toContain("nothing can be compared for Glendale yet")
    expect(within(head).getByText("Nothing to compare yet")).toBeTruthy()
    expect(within(head).getByRole("link", { name: "Count Glendale" })).toBeTruthy()
  })

  it("says how it is worked out, and what was left out of sold", () => {
    show(view())
    const how = screen.getByLabelText("How this is worked out")
    expect(how.textContent).toContain("3 items sold have no recipe linked and 39 add-ons have no recipe linked, so they are not in sold.")
    expect(how.textContent).toContain("83 items on cancelled orders are left out.")
  })
})
