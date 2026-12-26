// @vitest-environment jsdom
/**
 * The phone composition, and specifically the chrome around it.
 *
 * `npm run fidelity` measures this page against `P.overview.phone()` — but its
 * phone surface root is `#phoneHost .pframe .mscroll`, so `.mtop` is outside
 * everything it compares. The store selector and the date control live there.
 * That is how a phone-only reader ended up unable to change the store, the
 * range or the comparison on a page that reads all three from the URL, with
 * every gate in this repo green. These tests are that surface's gate.
 */
import { describe, it, expect, vi } from "vitest"
import { render, fireEvent, within, waitFor } from "@testing-library/react"

const push = vi.fn()
// The SHELL around the island reads the URL directly now — `usePathname()` for
// the back trail and whether the page has a window, `useSearchParams()` for the
// store. `SEARCH` is set by `renderPhone` so the two agree, as they do in a
// browser.
let SEARCH = ""
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/m",
  useSearchParams: () => new URLSearchParams(SEARCH),
}))

import { PhoneShell } from "@/components/counter"
import { CounterPhoneOverviewClient } from "@/app/(mobile)/m/(counter)/counter-phone-overview-client"
import { ready, notComputed } from "@/lib/counter/section-data"
import type { OverviewSections } from "@/lib/counter/adapters/overview"
import { OVERVIEW_PLAIN } from "./fixtures/overview-plain"

const STORES = [
  { id: "hollywood", name: "Hollywood", stage: "trading" as const },
  { id: "glendale", name: "Glendale", stage: "pre_open" as const },
]

const sections: OverviewSections = {
  plain: ready(OVERVIEW_PLAIN),
  sales: ready({
    grossSales: 7468,
    series: [11895, 7468],
    note: "291 orders · $25.66 ticket",
    comparison: "▼ 37.2% vs the prior period",
    comparisonTone: "is-down",
  }),
  splh: notComputed("sales per labor hour"),
  strip: ready([
    { label: "Orders", value: "1,024" },
    { label: "Avg ticket", value: "$25.66" },
  ]),
  verdict: ready({ tone: "bad", headline: "One figure is over", body: "Food cost is 31.4%." }),
  moving: ready([
    { label: "Range", value: "1 days", note: "1 daily buckets · no comparison" },
    { label: "Not in the figures", value: "2", note: "open orders" },
  ]),
  needsYou: ready([
    { key: "a1", tone: "bad", lead: "3", unit: "days open", title: "Invoice lines", body: "Short of the header total." },
  ]),
  salesChart: ready({ labels: ["Mon"], series: [{ name: "Net sales", color: "var(--ink)", data: [7468] }] }),
  splhChart: notComputed("sales per labor hour"),
  stores: ready([
    {
      kind: "trading",
      id: "hollywood",
      name: "Hollywood",
      stage: "trading",
      grossSales: 7468,
      series: [7468],
      comparison: "no comparison set",
      orders: 291,
      ticket: 25.66,
      salesPerHour: 71.4,
      kept: 3800,
      keptAtMost: false,
      channels: [{ id: "house", net: 4000, orders: 160, commission: 0, ticket: 25 }],
    },
    { kind: "pre_open", id: "glendale", name: "Glendale", opensOn: null, missingFromFile: ["Rent"] },
  ]),
  comparison: notComputed("the comparison drill"),
  channels: notComputed("the channel mix"),
  invoices: notComputed("invoices"),
  ratings: notComputed("guest ratings"),
  // Not on the phone — the desk's third tile. Present so the shape is whole.
  feeds: notComputed("feed health"),
}

/** The sheet `.mdate` controls — `.mtop` holds two. */
function dateSheet(container: HTMLElement): Promise<HTMLElement> {
  const id = container.querySelector(".mdate")!.getAttribute("aria-controls")!
  // The sheet's drawer loads on the first tap (next/dynamic).
  return waitFor(() => { const el = document.getElementById(id); if (!el) throw new Error("sheet not drawn yet"); return el })
}

/**
 * The page as its LAYOUT composes it. `.ct-root.ct-phone`, `.mtop` and
 * `.mscroll` moved out of this island into
 * `src/app/(mobile)/m/(counter)/layout.tsx`, so a test rendering the island
 * alone would be asserting against half a page.
 */
function renderPhone(params = "") {
  push.mockClear()
  SEARCH = params
  return render(
    <PhoneShell stores={STORES} today={new Date(2026, 7, 25)}>
      <CounterPhoneOverviewClient
        params={params}
        stores={STORES}
        crew={{ count: 0, at: 1, latest: null }}
        today={new Date(2026, 7, 25)}
        sections={sections}
      />
    </PhoneShell>,
  )
}

describe("Counter Overview — the phone", () => {
  it("puts .ct-root and .ct-phone ABOVE .mscroll, so .mtop is inside the token root", () => {
    // `.pframe`'s own arrangement. `.mtop` reads `--chrome` and `--line`, which
    // the alias layer declares only on a Counter root; left outside, the bar
    // would render with no ground and no rule under it.
    const { container } = renderPhone()
    const root = container.firstElementChild as HTMLElement
    expect(root.className).toBe("ct-root ct-phone")
    const kids = [...root.children].map((c) => c.className)
    expect(kids).toEqual(["mtop", "mscroll"])
  })

  it("renders the store and the date controls a phone-only reader needs", () => {
    const { container } = renderPhone()
    const top = container.querySelector(".mtop")!
    expect(top.querySelector(".st")!.tagName).toBe("BUTTON")
    expect(top.querySelector(".mdate")!.tagName).toBe("BUTTON")
  })

  it("the store control writes ?store — the SAME parameter the desk writes", async () => {
    // Not `?period=`. Two range vocabularies on one page is note 60's defect,
    // and it is why the editorial MToolbar could not simply be kept.
    const { container } = renderPhone()
    fireEvent.click(container.querySelector(".st")!)
    // The store sheet is the one `.st` controls — two sheets live in `.mtop`.
    // Its drawer loads on the first tap (next/dynamic).
    const storeSheet = await waitFor(() => { const el = document.getElementById(container.querySelector(".st")!.getAttribute("aria-controls")!); if (!el) throw new Error("sheet not drawn yet"); return el })
    fireEvent.click(within(storeSheet).getByText("Glendale"))
    expect(push).toHaveBeenCalledWith("/m?store=glendale", { scroll: false })
  })

  it("the date control writes ?range, and drops it again at the default", async () => {
    const { container } = renderPhone("store=hollywood")
    fireEvent.click(container.querySelector(".mdate")!)
    const sheet = within(await dateSheet(container))

    fireEvent.click(sheet.getByText("Last 7 days"))
    expect(push).toHaveBeenLastCalledWith("/m?store=hollywood&range=d7", { scroll: false })

    // `writeCounterParams` drops anything at its default, so a shared phone URL
    // is the same short URL the desk produces.
    fireEvent.click(sheet.getByText("Yesterday"))
    expect(push).toHaveBeenLastCalledWith("/m?store=hollywood", { scroll: false })
  })

  it("the comparison control writes ?cmp", async () => {
    const { container } = renderPhone()
    fireEvent.click(container.querySelector(".mdate")!)
    const cmp = (await dateSheet(container)).querySelector(".drcmp")!
    fireEvent.click(within(cmp as HTMLElement).getByText("None"))
    expect(push).toHaveBeenLastCalledWith("/m?cmp=none", { scroll: false })
  })

  it("the store the URL names is the store the control shows", () => {
    const { container } = renderPhone("store=glendale")
    expect(container.querySelector(".st")!.textContent).toContain("Glendale")
  })

  it("adds no landmark outside .mscroll, so the fidelity count is unmoved", () => {
    // Our extraction root on the phone is `main.m-shell__main`, which contains
    // the chrome the prototype's `.mscroll` root excludes. A landmark up here
    // would be reported as an EXTRA — and an extra silently leaves the
    // rendering comparison (ruling F-R8), shrinking what is checked.
    const { container } = renderPhone()
    fireEvent.click(container.querySelector(".st")!)
    fireEvent.click(container.querySelector(".mdate")!)
    const CLASSES = [
      "dispatch", "headline", "fig", "say", "hfloor", "strip", "sec", "moving",
      "askbar", "sugs", "sug", "queue", "qitem", "stores", "stcard", "chan",
      "chan__row", "cbar", "gap", "ch", "drill", "tbl", "wkt", "blt", "mtr",
      "wf", "kv", "sp", "band", "sec__head", "sec__body", "btnrow", "btn",
      "empty", "mstrip", "mlist", "mhead", "moneyline",
    ]
    const top = container.querySelector(".mtop")!
    const found = [...top.querySelectorAll("*")]
      .flatMap((el) => CLASSES.filter((c) => el.classList.contains(c)))
    expect(found).toEqual([])
  })

  it("leads with the Overview made plain, stacked, and puts the old phone page in tabs after it", () => {
    const { container } = renderPhone()
    const scroll = container.querySelector(".mscroll")!
    const tabs = scroll.querySelector(".cu-pagetabs") as HTMLElement
    const panels = [...tabs.querySelectorAll<HTMLElement>(":scope > .cu-pagetabs__panel")]
    // The same tabs as the desk, in the same order (the last is "Alerts" on the phone).
    expect(panels.map((p) => p.dataset.tab)).toEqual(["summary", "trends", "stores", "checks"])
    expect(panels.map((p) => p.hidden)).toEqual([false, true, true, true])
    const stack = panels[0].querySelector(".cu-stack")!
    // The answer is on Summary, and the old head block is on Trends.
    expect(panels[1].querySelector(".mhead")).not.toBeNull()
    expect(stack.querySelector(".cu-answer")!.textContent).toContain("Hollywood sold $7,468")
    // The P&L button stays on the phone.
    expect(stack.querySelector<HTMLAnchorElement>("a[href^='/m/pnl']")).not.toBeNull()
    // Needs you, folded, on Summary.
    const needs = panels[0].querySelector("details.cu-needs") as HTMLDetailsElement
    expect(needs.open).toBe(false)
  })

  it("tapping a week bar writes the range the date sheet writes", () => {
    const { container } = renderPhone()
    fireEvent.click(container.querySelectorAll(".cu-weeks__bars button")[0])
    expect(push).toHaveBeenCalledTimes(1)
    expect(String(push.mock.calls[0][0])).toBe("/m?from=2026-08-10&to=2026-08-16")
  })

  it("still keeps the phone's own head block, and the fall reads as a fall", () => {
    const { container } = renderPhone()
    const head = container.querySelector(".mhead")!
    expect(head.querySelector(".v")!.textContent).toBe("$7,468")
    expect(head.querySelector(".d")!.className).toBe("d is-down")
  })

  it("the moving band is ONE cell on the phone, whatever the adapter built", () => {
    // Three cells at 316px wrap into a seamless block with rules through the
    // middle of it; the prototype's phone passes one, and the first is the
    // range — the only one of the three that is about the page rather than
    // about a figure that is no longer on it.
    const { container } = renderPhone()
    const moving = container.querySelector(".moving")!
    expect(moving.children).toHaveLength(1)
    expect(moving.textContent).toContain("Range")
  })
})
