// @vitest-environment jsdom
/**
 * Inventory, This week, drawn from fixtures: the figure and the stores, a
 * judged store's card (what happened, as counted, moves), an item opened
 * inside it, and the weeks that have no figures: not counted, a first
 * inventory, being entered, not started. What opens later is read through
 * mocked actions. The words are swept in `inventory-words.test.tsx`; the
 * sentences and sums themselves are `tests/lib/counter/this-week.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"

const nav = vi.hoisted(() => ({ path: "/dashboard/count", refresh: vi.fn(), params: null as null | { of: string; q: URLSearchParams } }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: nav.refresh, replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  // One object per address, as the router's is: a new one means the address changed.
  useSearchParams: () => {
    if (nav.params?.of !== window.location.search) nav.params = { of: window.location.search, q: new URLSearchParams(window.location.search) }
    return nav.params.q
  },
  useParams: () => ({}),
}))
const plain = vi.hoisted(() => ({ openItem: vi.fn(), openSheet: vi.fn() }))
vi.mock("@/lib/counter/actions/inventory-plain", () => plain)
const weeks = vi.hoisted(() => ({ openWeek: vi.fn(), openLive: vi.fn() }))
vi.mock("@/lib/counter/actions/this-week", () => weeks)
// The real modules reach the database client as they load.
vi.mock("@/lib/counter/actions/count", () => ({ loadMoveWeeks: vi.fn(), moveCountToWeek: vi.fn() }))
const between = vi.hoisted(() => ({ recordMove: vi.fn(), undoMove: vi.fn(), dismissMoveHint: vi.fn() }))
vi.mock("@/lib/counter/actions/inventory-moves", () => between)

vi.mock("@/styles/counter-inv-week.css", () => ({}))
vi.mock("@/styles/counter-inv-live.css", () => ({}))

import { loading, ready } from "@/lib/counter/section-data"
import type { ThisWeek } from "@/lib/counter/this-week"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"
import * as px from "./fixtures/inventory-plain"

const text = () => document.body.textContent ?? ""
const button = (name: RegExp | string) => screen.getByRole("button", { name })
const card = () => document.querySelector<HTMLElement>(".cks-card")!
const linkIn = (name: string) => screen.getByRole("link", { name }).getAttribute("href")

function draw(search = "", data: ThisWeek = px.thisWeek(), phone = false) {
  nav.path = phone ? "/m/count" : "/dashboard/count"
  window.history.replaceState(null, "", `${nav.path}${search && `?${search}`}`)
  const page = (d: ThisWeek) => <HomeClient phone={phone} sections={{ week: ready(d) }} />
  const r = render(page(data))
  return { ...r, fresh: (d: ThisWeek) => r.rerender(page(d)) }
}

beforeEach(() => {
  // jsdom has none: a wide window, a mouse, motion allowed.
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
  Element.prototype.scrollIntoView = () => {}
  for (const f of [...Object.values(plain), ...Object.values(weeks), ...Object.values(between), nav.refresh]) f.mockReset()
  plain.openItem.mockResolvedValue({ ok: true, data: px.itemDetail() })
  plain.openSheet.mockResolvedValue({ ok: true, data: px.sheet() })
  weeks.openWeek.mockResolvedValue({ ok: true, data: { s_hw: { ...px.plainWeek([{ ...px.ROWS[0], figs: px.ROWS[0].before! }]), latest: false, countId: "c_hw_1" } } })
  weeks.openLive.mockResolvedValue({ ok: true, data: px.live() })
  for (const f of Object.values(between)) f.mockResolvedValue({ ok: true, id: "t_new" })
})
afterEach(cleanup)

describe("the week", () => {
  it("leads with what is missing, then a row per store, then what to look at first", () => {
    draw()
    expect(document.querySelector(".inv-big")?.textContent).toBe("$40")
    expect(text()).toContain("of food is missing for the week ending Dec 13. It was the first inventory at Van Nuys. Glendale was not counted.")
    const rows = [...document.querySelectorAll(".cks-list .inv-r")].map((r) => r.textContent)
    expect(rows[0]).toContain("GlendaleNot counted")
    expect(rows[1]).toContain("Hollywood1 missing a lot, 1 over-ordered")
    expect(rows[2]).toContain("Van NuysFirst inventory")
    expect(rows[3]).toContain("Burger bunsHollywood, 80 buns$40")
    // Hollywood's card is open: who, when and how long.
    expect(card().textContent).toContain("Counted Dec 13 at 10:02 pm by Maria, took 34 min")
  })

  it("lists every item worst first and a tile keeps one kind", () => {
    draw()
    const items = () => [...card().querySelectorAll(".inv-i .inv-x > b")].map((b) => b.textContent)
    expect(items()).toEqual(["Burger buns", "Fries", "Mexican Coke", "Lettuce"])
    const tile = within(screen.getByRole("group", { name: "Show only" })).getByRole("button", { name: /Can\u2019t tell yet/ })
    fireEvent.click(tile)
    expect(items()).toEqual(["Lettuce"])
    expect(card().textContent).toContain("Lettuce has no size yet.")
    fireEvent.click(tile)
    expect(items()).toHaveLength(4)
  })

  it("stops a long list at eight, the rest one tap away", () => {
    draw("", px.thisWeek(px.plainWeek(Array.from({ length: 11 }, (_, i) => ({ ...px.ROWS[2], id: `i${i}`, name: `Item ${i}` })))))
    expect(card().querySelectorAll(".inv-i")).toHaveLength(8)
    fireEvent.click(button("Show all 11"))
    expect(card().querySelectorAll(".inv-i")).toHaveLength(11)
  })

  it("reads another week when it is picked, holding its place in the card, and keeps it", async () => {
    let answer: (v: unknown) => void = () => {}
    weeks.openWeek.mockImplementation(() => new Promise((r) => (answer = r)))
    draw()
    fireEvent.click(button(/Week ending Dec 6/))
    expect(new URLSearchParams(window.location.search).get("week")).toBe("2026-11-30")
    expect(weeks.openWeek).toHaveBeenCalledWith({ week: "2026-11-30" })
    expect(card().querySelectorAll(".inv-i")).toHaveLength(0)
    await act(async () => answer({ ok: true, data: { s_hw: { ...px.plainWeek([px.ROWS[2]]), countId: "c_hw_1" } } }))
    expect(card().querySelectorAll(".inv-i")).toHaveLength(1)
    fireEvent.click(button(/Week ending Dec 13/))
    fireEvent.click(button(/Week ending Dec 6/))
    expect(weeks.openWeek).toHaveBeenCalledTimes(1)
  })

  it("says so when a week does not load, and tries again", async () => {
    weeks.openWeek.mockResolvedValueOnce({ ok: false, error: "This did not load. Try again." })
    draw("week=2026-11-30&store=s_hw")
    await screen.findByText("This did not load. Try again.")
    fireEvent.click(button("Try again"))
    await waitFor(() => expect(card().querySelectorAll(".inv-i")).toHaveLength(1))
  })

  it("holds the page's shape while it loads", () => {
    render(<HomeClient sections={{ week: loading() }} />)
    expect(screen.getByRole("link", { name: "Count inventory" })).toBeTruthy()
    expect(document.querySelectorAll(".cks-bone").length).toBeGreaterThan(5)
  })
})

describe("an item, opened inside the card", () => {
  const openBuns = async () => {
    fireEvent.click(within(card()).getByRole("button", { name: /Burger buns/ }))
    await screen.findByText("Missing each week")
  }

  it("says what happened, does the sum in order, and lists what to check", async () => {
    draw()
    await openBuns()
    expect(card().textContent).toContain("Hollywood had 600 buns and sold 420. 100 are on the shelf, so 80 are missing, about $40.")
    expect([...within(card()).getByRole("list", { name: "How it adds up" }).children].map((l) => (l.getAttribute("data-sign") ?? "") + l.textContent)).toEqual(["120Started with", "+480Came in", "\u2212420Sold", "\u2212100Left", "=80Missing"])
    await waitFor(() => expect(card().textContent).toContain("Maria entered 2 cases + 4 loose buns."))
    // Neither other store can be compared that week: it says so, and does not say nothing moved.
    expect(card().textContent).toContain("Glendale and Van Nuys can\u2019t be checked for this week.")
    expect(plain.openItem).toHaveBeenCalledTimes(1)
    expect(plain.openItem).toHaveBeenCalledWith({ storeId: "s_hw", ingredientId: "i_buns", week: "c_hw_2" })
  })

  it("goes to another week from its columns, still on the item, and Back returns to the list", async () => {
    draw()
    await openBuns()
    fireEvent.click(await screen.findByRole("button", { name: "Week ending Dec 6, 30 buns missing" }))
    await waitFor(() => expect(card().textContent).toContain("so 30 are missing"))
    expect(new URLSearchParams(window.location.search).get("item")).toBe("i_buns")
    fireEvent.click(within(card()).getByRole("button", { name: "Back" }))
    expect(screen.getByRole("group", { name: "Show only" })).toBeTruthy()
  })

  it("keeps the sum when the item's weeks do not load, and offers to try again", async () => {
    plain.openItem.mockResolvedValueOnce({ ok: false, error: "This did not load. Try again." })
    draw("item=i_buns&store=s_hw")
    await screen.findByRole("alert")
    expect(card().textContent).toContain("80 are missing")
    fireEvent.click(button("Try again"))
    await screen.findByRole("button", { name: /Week ending Dec 6, 30 buns missing/ })
  })

  it("sends an item with no size to Items & sizes, and an over-ordered one to the order", async () => {
    draw("item=i_lettuce&store=s_hw")
    await screen.findByText("Missing each week")
    expect(linkIn("Open it in Items")).toBe("/dashboard/count/setup?store=s_hw&item=i_lettuce")
    cleanup()
    draw("item=i_fries&store=s_hw")
    await screen.findByText("It is left off the next order")
    expect(linkIn("See the order")).toBe("/dashboard/count/order?store=s_hw")
  })
})

describe("moves between stores", () => {
  const moved = {
    ...px.ROWS[0],
    boxes: { countItemId: "ci_buns", layers: [{ index: 0, label: "Cases", per: 72 }, { index: 1, label: "Bags", per: 12 }], size: 2 },
    moves: [{ id: "t1", dir: "out" as const, store: px.GL, qty: 144, words: "2 cases", saidAt: "2026-12-15T18:00:00Z", by: "Chris", source: "button" }],
    since: [{ id: "t9", dir: "out" as const, store: px.GL, qty: 72, words: "1 case", saidAt: "2026-12-16T18:00:00Z", by: "Chris", source: "button" }],
  }
  const hint = {
    key: "k", ingredientId: "i_buns", name: "Burger buns", rawName: "Burger buns", hasPhoto: false, from: px.HW, to: px.GL, missing: 80, extra: 75, unit: px.ROWS[0].unit!,
    suggest: { countItemId: "ci_buns", values: [1, 0], words: "1 case", qty: 72 }, at: "2026-12-10T12:00:00.000Z", weekId: "c_hw_2", weekKey: "2026-12-07",
  }
  const week = (o = {}) => px.thisWeek({ ...px.plainWeek([moved, ...px.ROWS.slice(1)]), ...o })

  it("asks Did this move? on the tab, in the tab's own number and on the item; Yes records it and can be taken back", async () => {
    draw("tab=moves&store=s_hw", week({ hints: [hint] }))
    expect(screen.getByLabelText("1 to answer")).toBeTruthy()
    const ask = await screen.findByRole("region", { name: "Did Burger buns move?" })
    expect(ask.textContent).toContain("Did Hollywood send burger buns to Glendale this week?")
    fireEvent.click(within(ask).getByRole("button", { name: "Yes, 1 case" }))
    await waitFor(() => expect(between.recordMove).toHaveBeenCalledWith({
      fromStoreId: "s_hw", toStoreId: "s_gl", ingredientId: "i_buns", countItemId: "ci_buns", values: [1, 0],
      weekId: "c_hw_2", when: "week", source: "hint", at: "2026-12-10T12:00:00.000Z",
    }))
    await screen.findByText("1 case moved to Glendale")
    fireEvent.click(within(document.querySelector<HTMLElement>(".inv-say")!).getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(between.undoMove).toHaveBeenCalledWith({ moveId: "t_new" }))
    cleanup()
    draw("item=i_buns&store=s_hw", week({ hints: [hint] }))
    await screen.findByText("Did 1 case go to Glendale?")
    fireEvent.click(button("No"))
    await waitFor(() => expect(between.dismissMoveHint).toHaveBeenCalledWith({ fromStoreId: "s_hw", toStoreId: "s_gl", ingredientId: "i_buns", weekKey: "2026-12-07" }))
  })

  it("shows the figures a move changed as soon as the server hands them over", () => {
    const { fresh } = draw("store=s_hw", week())
    expect(document.querySelector(".inv-big")?.textContent).toBe("$40")
    fresh(px.thisWeek(px.plainWeek(px.ROWS.slice(1))))
    expect([...card().querySelectorAll(".inv-i .inv-x > b")].map((b) => b.textContent)).not.toContain("Burger buns")
  })

  it("puts a move in the item's sum, and one since the last inventory under it, each with Undo", async () => {
    draw("item=i_buns&store=s_hw", week())
    const sum = await screen.findByRole("list", { name: "How it adds up" })
    expect(sum.textContent).toContain("144To Glendale")
    expect(sum.textContent).not.toContain("72")
    expect(card().textContent).toContain("What moved since the last inventory is not in this sum.")
    fireEvent.click(button("Undo: Burger buns, 1 case to Glendale"))
    await waitFor(() => expect(between.undoMove).toHaveBeenCalledWith({ moveId: "t9" }))
  })

  it("has no move button on an item with no box to enter it in", async () => {
    draw("item=i_fries&store=s_hw", week())
    await screen.findByText("Missing each week")
    expect(screen.queryByRole("button", { name: "Moved to another store" })).toBeNull()
  })

  it("adds a move: the store, a stepper per box, when, where it will show, and one save for a double tap", async () => {
    draw("item=i_buns&store=s_hw", week())
    fireEvent.click(await screen.findByRole("button", { name: "Moved to another store" }))
    const form = screen.getByRole("region", { name: "Add a move" })
    const pressed = (name: string) => within(within(form).getByRole("group", { name })).getAllByRole("button").map((b) => [b.textContent, b.getAttribute("aria-pressed")])
    expect(pressed("The store it went to")).toEqual([["Glendale", "true"], ["Van Nuys", "false"]])
    // On the latest week it starts on "Since the last inventory": that inventory already had this stock on its shelf.
    expect(pressed("When it was moved")).toEqual([["Since the last inventory", "true"], ["Week ending Dec 13", "false"], ["The week before", "false"]])
    expect(form.textContent).toContain("It goes in the next week each store finishes")
    expect(within(form).getByRole("button", { name: "Pick how many" })).toHaveProperty("disabled", true)
    for (const b of ["cases", "cases", "bags"]) fireEvent.click(within(form).getByRole("button", { name: `One more, ${b}` }))
    expect(form.textContent).toContain("156 buns in all.")
    fireEvent.click(within(form).getByRole("button", { name: "The week before" }))
    fireEvent.click(within(form).getByRole("button", { name: "Van Nuys" }))
    // Van Nuys has no inventory: the note does not promise it shows there.
    expect(form.textContent).toContain("Van Nuys has no inventory yet, so its first one will find this on the shelf.")
    const go = within(form).getByRole("button", { name: /^Move 2 cases .* to Van Nuys$/ })
    fireEvent.click(go)
    fireEvent.click(go)
    await waitFor(() => expect(between.recordMove).toHaveBeenCalledWith({
      fromStoreId: "s_hw", toStoreId: "s_vn", ingredientId: "i_buns", countItemId: "ci_buns", values: [2, 1], weekId: "c_hw_2", when: "before", source: "button",
    }))
    expect(between.recordMove).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole("region", { name: "Add a move" })).toBeNull())
  })

  it("says so when a move does not save, and keeps the form", async () => {
    between.recordMove.mockResolvedValue({ ok: false, error: "That item is not on the list." })
    draw("item=i_buns&store=s_hw", week({ latest: false }))
    fireEvent.click(await screen.findByRole("button", { name: "Moved to another store" }))
    // An older week starts on that week.
    expect(button("Week ending Dec 13").getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(button("One more, cases"))
    fireEvent.click(button("Move 1 case to Glendale"))
    expect((await screen.findByRole("alert")).textContent).toContain("That item is not on the list.")
    expect(screen.getByRole("region", { name: "Add a move" })).toBeTruthy()
  })
})

describe("a week with nothing to add up", () => {
  it("not counted: hands over the crew's link, says only that it was copied, and offers to count it", async () => {
    const writeText = vi.fn(async () => {})
    Object.assign(navigator, { clipboard: { writeText } })
    draw("store=s_gl")
    expect(card().textContent).toContain("Glendale was not counted for the week ending Dec 13.")
    expect(linkIn("Count it myself")).toBe("/dashboard/count/walk?store=s_gl")
    fireEvent.click(button("Copy the crew link"))
    await screen.findByText("Link copied. Paste it to Glendale\u2019s crew.")
    expect(writeText).toHaveBeenCalledWith("https://app/checks/s_gl?inventory")
  })

  it("a first inventory says why there is nothing yet, and still shows the sheet", async () => {
    draw("store=s_vn")
    expect(card().textContent).toContain("This was Van Nuys\u2019s first inventory.")
    fireEvent.click(button("As counted"))
    await screen.findByText("Burger buns", { selector: ".cks-card *" })
    expect(plain.openSheet).toHaveBeenCalledWith({ storeId: "s_vn", countId: "c_vn_1" })
  })

  it("being entered: each place, what was just counted, and Get the latest", async () => {
    draw("week=2026-12-14&store=s_gl")
    expect(document.querySelector(".inv-big")).toBeNull()
    expect(text()).toContain("Glendale is counting now, 14 of 33 done.")
    await screen.findByText("5 cases + 7 packs")
    expect(card().textContent).toContain("Fridge2 left")
    expect(card().textContent).toContain("4 min ago")
    fireEvent.click(button("Get the latest"))
    await waitFor(() => expect(weeks.openLive).toHaveBeenCalledTimes(2))
    expect(linkIn("Finish it myself")).toBe("/dashboard/count/walk?store=s_gl")
  })

  it("sent in since the page was drawn: the page reads its figures again", async () => {
    weeks.openLive.mockResolvedValue({ ok: true, data: px.live("in") })
    draw("week=2026-12-14&store=s_gl")
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled())
    // Asked for the week on screen, so last week's being in never reads as this week's.
    expect(weeks.openLive).toHaveBeenCalledWith({ storeId: "s_gl", week: "2026-12-14" })
  })

  it("not started: until when it can be sent, and no crew link for a store whose crew have no page", async () => {
    weeks.openLive.mockResolvedValue({ ok: true, data: px.live("none") })
    draw("week=2026-12-14&store=s_vn")
    await screen.findByText("Van Nuys has not started.")
    expect(card().textContent).toContain("until Wed Dec 23 at 4 am")
    expect(screen.queryByRole("button", { name: "Copy the crew link" })).toBeNull()
  })
})

describe("on a phone", () => {
  it("the list is the page, a store opens over it, and Back closes it", async () => {
    const { fresh } = draw("", undefined, true)
    expect(document.querySelector("dialog")).toBeNull()
    fireEvent.click(button(/^.*Hollywood1 missing a lot/))
    const over = await screen.findByRole("dialog", { name: "Hollywood, week ending Dec 13" })
    expect(within(over).getByRole("button", { name: "Items" })).toBeTruthy()
    fireEvent.click(within(over).getByRole("button", { name: "Back" }))
    // The browser's own Back: the address loses the store, and the router draws the page again.
    await waitFor(() => expect(window.location.search).toBe(""))
    fresh(px.thisWeek())
    await waitFor(() => expect(document.querySelector("dialog")).toBeNull())
  })
})
