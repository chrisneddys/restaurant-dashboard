// @vitest-environment jsdom
/**
 * Inventory made plain (layout C, owner-picked 2026-12-17), drawn from
 * fixture boards: the home's store cards, one store's screen (its name always
 * in view, the week arrows, the tiles and the list worst first), an item
 * opened in place, To order with the over-ordered items left off, and Past
 * weeks with a sheet as entered. What opens lazily is read through mocked
 * actions, and only when opened. The words are swept in
 * `inventory-words.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ReactElement } from "react"

const nav = vi.hoisted(() => ({ search: "", path: "/dashboard/count" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
  useParams: () => ({}),
}))
const actions = vi.hoisted(() => ({
  openItem: vi.fn(),
  openPastWeeks: vi.fn(),
  openSheet: vi.fn(),
  openOrder: vi.fn(),
}))
vi.mock("@/lib/counter/actions/inventory-plain", () => actions)
const sentActions = vi.hoisted(() => ({ markOrderSent: vi.fn(), undoOrderSent: vi.fn() }))
vi.mock("@/lib/counter/actions/sent-orders", () => sentActions)
vi.mock("@/lib/counter/actions/vendor-days", () => ({ saveVendorDays: vi.fn() }))
const moves = vi.hoisted(() => ({ loadMoveWeeks: vi.fn(), moveCountToWeek: vi.fn() }))
// The real module reaches the database client as it loads, and CI has no DATABASE_URL: only the two moves are used here.
vi.mock("@/lib/counter/actions/count", () => moves)
const between = vi.hoisted(() => ({ recordMove: vi.fn(), undoMove: vi.fn(), dismissMoveHint: vi.fn() }))
// Moves between stores: the real module reaches the database client as it loads.
vi.mock("@/lib/counter/actions/inventory-moves", () => between)
const alerts = vi.hoisted(() => ({ closeAlertRow: vi.fn() }))
vi.mock("@/lib/counter/actions/alert", () => alerts)

import { StoreBarStores } from "@/components/counter"
import { empty, loading, ready, type SectionData } from "@/lib/counter/section-data"
import type { PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"
import { StoreClient } from "@/app/dashboard/(counter)/count/store/store-client"
import { leaveOff } from "@/app/dashboard/(counter)/count/store/order-tab"
import * as hx from "./fixtures/inventory-home"
import * as px from "./fixtures/inventory-plain"

const stores = [{ id: "s_gl", name: "Chris N Eddys - Glendale", stage: "trading" }, { id: "s_vn", name: "Chris N Eddys - Van Nuys", stage: "trading" }, { id: "s_hw", name: "Chris N Eddys - Hollywood", stage: "trading" }]
const arrived = Object.assign(Promise.resolve(stores), { status: "fulfilled", value: stores }) as never

function draw(path: string, search: string, page: ReactElement) {
  nav.path = path
  nav.search = search
  return render(<StoreBarStores stores={arrived}>{page}</StoreBarStores>)
}
const text = () => document.body.textContent ?? ""
const hrefOf = (name: RegExp | string) => screen.getByRole("link", { name }).getAttribute("href")

/** The Hollywood board with only Hollywood on it, as `openOrder` reads it. */
function hollywoodOrder() {
  const board = hx.orderBoard()
  return { ...board, stores: board.stores.filter((s) => s.id === "s_hw") }
}

beforeEach(() => {
  for (const f of [...Object.values(actions), ...Object.values(sentActions)]) f.mockReset()
  actions.openItem.mockResolvedValue({ ok: true, data: px.itemDetail() })
  actions.openPastWeeks.mockResolvedValue({ ok: true, data: px.pastWeeks() })
  actions.openSheet.mockResolvedValue({ ok: true, data: px.sheet() })
  actions.openOrder.mockResolvedValue({ ok: true, data: { board: hollywoodOrder(), offIds: ["i_fries"], overNames: ["Fries"], sent: [], offList: [], supplies: [] } })
})
afterEach(cleanup)

describe("home", () => {
  const home = (over = {}) => draw("/dashboard/count", "", <HomeClient sections={{ cards: ready(px.homeCards()), supplies: empty("all_clear"), week: ready(hx.weekBoard()), ...over }} />)

  it("is a card per store in its own colour, each opening that store, with no tabs and no store bar", () => {
    home()
    expect(screen.queryByRole("tablist")).toBeNull()
    expect(screen.queryByRole("navigation", { name: "Store" })).toBeNull()
    const cards = [...document.querySelectorAll<HTMLElement>("article.ip-store")]
    expect(cards.map((c) => c.querySelector(".cu-store__name")?.textContent)).toEqual(["Glendale", "Hollywood", "Van Nuys"])
    expect(cards.map((c) => within(c).getByRole("link", { name: /^Open / }).getAttribute("href"))).toEqual([
      "/dashboard/count/store/s_gl",
      "/dashboard/count/store/s_hw",
      "/dashboard/count/store/s_vn",
    ])
    expect(cards.map((c) => c.querySelector<HTMLElement>(".ih-sq")?.style.getPropertyValue("--c"))).toEqual(["var(--ct-store-1)", "var(--ct-store-2)", "var(--ct-store-3)"])
    expect(cards[1].textContent).toContain("Open Hollywood")
  })

  it("picks a store from the head, All being this page", () => {
    home()
    const picks = within(screen.getByRole("navigation", { name: "Pick a store" })).getAllByRole("link")
    expect(picks.map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")])).toEqual([
      ["All", "/dashboard/count", "page"],
      ["Glendale", "/dashboard/count/store/s_gl", null],
      ["Hollywood", "/dashboard/count/store/s_hw", null],
      ["Van Nuys", "/dashboard/count/store/s_vn", null],
    ])
  })

  it("says on each card what adds up, what is missing a lot and what looks over-ordered, who did it and what to look at", () => {
    home()
    const hw = document.querySelectorAll("article.ip-store")[1]
    expect([...hw.querySelectorAll(".cu-store__figs > span")].map((s) => s.textContent)).toEqual(["Adds up1 of 4", "Missing a lot1", "Over-ordered1"])
    expect(hw.querySelector(".cu-status")?.textContent).toBe("1 missing a lot")
    expect(hw.textContent).toContain("Week of Dec 7 to Dec 13")
    expect(hw.textContent).toMatch(/Finished .* by Maria · took 34 min/)
    expect([...hw.querySelectorAll(".ip-look__item > span:last-child")].map((i) => i.textContent)).toEqual(["Burger buns, Missing a lot", "Fries, Over-ordered"])
    // A store with no finished inventory says so and has no figures.
    const gl = document.querySelector("article.ip-store")!
    expect(gl.textContent).toContain("No finished inventory yet")
    expect(gl.querySelector(".cu-store__figs")).toBeNull()
  })

  it("answers first across the stores, leaving out a store with no week", () => {
    home()
    const answer = document.querySelector(".ip-plain .cu-answer")!
    expect(answer.querySelector("b")?.textContent).toBe("Hollywood is missing the most")
    expect(answer.textContent).toMatch(/^One of two stores add up on their latest week\. Hollywood is missing the most, led by Burger buns\./)
    const bigs = [...document.querySelectorAll(".ip-plain .cu-big")]
    expect(bigs.map((b) => b.querySelector(".cu-big__label")?.textContent)).toEqual(["Missing, all stores", "Items that add up"])
    expect(bigs[1].querySelector(".cu-big__value")?.textContent).toBe("4 of 7")
    expect(bigs[0].textContent).toContain("Leaves out Glendale")
  })

  it("keeps the Do first line, starting an inventory, Sizes and list and Past inventories", () => {
    home()
    expect(text()).toContain("Do first: Glendale and Van Nuys are entered, not finished.")
    expect(hrefOf("Finish them")).toBe("/dashboard/count/walk")
    expect(hrefOf("Start an inventory")).toBe("/dashboard/count/walk")
    expect(hrefOf("Sizes and list")).toBe("/dashboard/count/setup")
    expect(hrefOf("Past inventories")).toBe("/dashboard/operations/inventory/counts")
  })

  it("with one store left, the Do first button opens that store's inventory at its last step", () => {
    const board = hx.weekBoard("part entered")
    home({ week: ready({ ...board, stores: board.stores.map((s) => (s.id === "s_gl" ? { ...s, entered: 29 } : { ...s, state: "finished" as const })) }) })
    expect(hrefOf("Finish it")).toBe("/dashboard/count/walk?store=s_gl&finish=1")
  })

  it("while loading shows a card per store by name, each holding its space", () => {
    draw("/dashboard/count", "", <HomeClient sections={{ cards: loading(), supplies: loading(), week: loading() }} />)
    expect([...document.querySelectorAll(".ip-store--loading .cu-store__name")].map((t) => t.textContent)).toEqual(["Glendale", "Hollywood", "Van Nuys"])
    expect(document.querySelectorAll(".ip-first")).toHaveLength(1)
  })
})

describe("one store", () => {
  const store = (search = "", week: SectionData<PlainWeek | null> = ready(px.plainWeek())) =>
    draw("/dashboard/count/store/s_hw", search, <StoreClient storeId="s_hw" sections={{ head: ready(px.storeHead()), week }} />)

  it("keeps the store's name in view with the week, who did it, the arrows and the chips", () => {
    store()
    expect(document.querySelector(".ip-where__name")?.textContent).toBe("Hollywood")
    expect(text()).toContain("Week of Dec 7 to Dec 13")
    expect(text()).toMatch(/Finished .* by Maria · took 34 min/)
    expect(hrefOf("The week before")).toBe("/dashboard/count/store/s_hw?week=c_hw_1")
    expect(screen.queryByRole("link", { name: "The week after" })).toBeNull()
    const chips = within(screen.getByRole("navigation", { name: "Pick a store" })).getAllByRole("link")
    expect(chips.map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")])).toEqual([
      ["All", "/dashboard/count", null],
      ["Glendale", "/dashboard/count/store/s_gl", null],
      ["Hollywood", "/dashboard/count/store/s_hw", "page"],
      ["Van Nuys", "/dashboard/count/store/s_vn", null],
    ])
  })

  it("keeps the open tab on the arrows and the chips", () => {
    store("tab=past")
    expect(hrefOf("The week before")).toBe("/dashboard/count/store/s_hw?week=c_hw_1&tab=past")
    expect(hrefOf("Glendale")).toBe("/dashboard/count/store/s_gl?tab=past")
  })

  it("answers first, with what went missing and how many items add up, each against the week before", () => {
    store()
    const bigs = [...document.querySelectorAll(".cu-big")]
    expect(bigs.map((x) => x.querySelector(".cu-big__label")?.textContent)).toEqual(["Missing last week", "Items that add up"])
    expect(bigs[1].querySelector(".cu-big__value")?.textContent).toBe("1 of 4")
    expect(document.querySelector(".cu-answer")?.textContent).toBeTruthy()
  })

  it("has three tabs, How it adds up first", () => {
    store()
    const tabs = [...document.querySelectorAll(".cu-tab")]
    expect(tabs.map((t) => t.textContent)).toEqual(["How it adds up", "To order", "Past weeks"])
    expect(tabs.map((t) => t.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"])
  })

  it("lists every item worst first, each with its bar, its status in words and Had · Sold · Left · Missing", () => {
    store()
    const items = [...document.querySelectorAll(".ip-list > .ip-item")]
    expect(items.map((i) => i.querySelector(".ip-item__name b")?.textContent)).toEqual(["Burger buns", "Fries", "Mexican Coke", "Lettuce"])
    expect(items.map((i) => i.querySelector(".cu-status")?.textContent)).toEqual(["Missing a lot", "Over-ordered", "Adds up", "Can't tell yet"])
    expect(items[0].querySelector(".ip-bar")?.getAttribute("aria-label")).toBe("Sold 420, left 100, missing 80 buns")
    // Can't tell yet says why instead of a bar.
    expect(items[3].querySelector(".ip-bar")).toBeNull()
    expect(items[3].textContent).toContain("Lettuce has no size yet.")
  })

  it("filters the list by a tile, each tile with the week before", () => {
    store()
    const tile = document.querySelector<HTMLButtonElement>('.ip-tile[data-status="over"]')!
    expect(tile.textContent).toContain("0 the week before")
    fireEvent.click(tile)
    expect(tile.getAttribute("aria-pressed")).toBe("true")
    expect([...document.querySelectorAll(".ip-list > .ip-item .ip-item__name b")].map((b) => b.textContent)).toEqual(["Fries"])
    fireEvent.click(tile)
    expect(document.querySelectorAll(".ip-list > .ip-item")).toHaveLength(4)
  })

  it("opens an item in place, reading its weeks and the other stores only then", async () => {
    store()
    expect(actions.openItem).not.toHaveBeenCalled()
    const btn = screen.getByRole("button", { name: /Burger buns/ })
    expect(btn.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(btn)
    expect(btn.getAttribute("aria-expanded")).toBe("true")
    // The opened item is its own chunk, so its read starts once that has loaded.
    await waitFor(() => expect(actions.openItem).toHaveBeenCalledWith({ storeId: "s_hw", ingredientId: "i_buns", week: "c_hw_2" }))
    const panel = document.getElementById(btn.getAttribute("aria-controls")!)!
    await waitFor(() => expect(panel.textContent).toContain("Left comes from the inventory: 2 cases + 4 loose buns."))
    expect(panel.textContent).toContain("Bought comes from invoices. Sold comes from orders.")
    // The change on the week before sits with the item's sum, not on its row.
    expect(panel.querySelector(".ip-delta")?.textContent).toBe("▲ 50 more missing than the week before")
    expect([...panel.querySelectorAll(".ip-other > b")].map((b) => b.textContent)).toEqual(["Glendale", "Van Nuys"])
    const weeks = within(within(panel).getByRole("table", { name: "Week by week" })).getAllByRole("row")
    expect(weeks).toHaveLength(3)
    expect(weeks[2].textContent).toContain("Jose · late")
    // Closing it again reads nothing more.
    fireEvent.click(btn)
    expect(btn.getAttribute("aria-expanded")).toBe("false")
    expect(actions.openItem).toHaveBeenCalledTimes(1)
    // Opening it a second time shows what was read, without asking again.
    fireEvent.click(btn)
    expect(document.getElementById(btn.getAttribute("aria-controls")!)?.textContent).toContain("2 cases + 4 loose buns")
    expect(actions.openItem).toHaveBeenCalledTimes(1)
  })

  it("says what to do when the item's weeks do not load", async () => {
    actions.openItem.mockResolvedValueOnce({ ok: false, error: "This did not load. Try again." })
    store()
    fireEvent.click(screen.getByRole("button", { name: /Burger buns/ }))
    await waitFor(() => expect(text()).toContain("This did not load. Try again."))
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    await waitFor(() => expect(actions.openItem).toHaveBeenCalledTimes(2))
  })

  it("with no week to add up yet, says so and offers to start one", () => {
    store("", ready(null))
    expect(text()).toContain("Nothing to add up yet")
    expect(hrefOf("Start an inventory")).toBe("/dashboard/count/walk?store=s_hw")
  })

  it("while loading still names the store", () => {
    draw("/dashboard/count/store/s_hw", "", <StoreClient storeId="s_hw" sections={{ head: loading(), week: loading() }} />)
    return waitFor(() => expect(document.querySelector(".ip-where__name")?.textContent).toBe("Hollywood"))
  })
})

describe("moves between stores, on a store's screen", () => {
  const CASES = { countItemId: "ci_buns", layers: [{ index: 0, label: "Cases", per: 72 }, { index: 1, label: "Bags", per: 12 }], size: 2 }
  const moved = {
    ...px.ROWS[0],
    boxes: CASES,
    moves: [{ id: "t1", dir: "out" as const, store: px.GL, qty: 144, words: "2 cases", saidAt: "2026-12-15T18:00:00Z", by: "Chris", source: "button" }],
  }
  const hint = {
    key: "s_hw|s_gl|i_buns|2026-12-07",
    ingredientId: "i_buns",
    name: "Burger buns",
    rawName: "Burger buns",
    hasPhoto: false,
    from: px.HW,
    to: px.GL,
    missing: 80,
    extra: 75,
    unit: px.ROWS[0].unit!,
    suggest: { countItemId: "ci_buns", values: [1, 0], words: "1 case", qty: 72 },
    at: "2026-12-10T12:00:00.000Z",
    weekId: "c_hw_2",
    weekKey: "2026-12-07",
  }
  const store = (rows = [moved, ...px.ROWS.slice(1)], hints: (typeof hint)[] = []) =>
    draw("/dashboard/count/store/s_hw", "", <StoreClient storeId="s_hw" sections={{ head: ready(px.storeHead()), week: ready({ ...px.plainWeek(rows), hints }) }} />)

  beforeEach(() => {
    for (const f of Object.values(between)) f.mockReset()
    for (const f of Object.values(between)) f.mockResolvedValue({ ok: true })
  })

  it("asks Did this move? at the top of How it adds up, with both stores' figures, and Yes records it while No keeps the answer", async () => {
    store(px.ROWS, [hint])
    const card = screen.getByRole("region", { name: "Burger buns look like they went to Glendale" })
    expect(card.textContent).toContain("Did this move?")
    expect([...card.querySelectorAll(".ip-hint__mini")].map((m) => m.textContent)).toEqual(["Hollywood80 missingbuns", "Glendale75 extrabuns"])
    expect(card.textContent).toContain("Did Hollywood send burger buns to Glendale this week?")
    fireEvent.click(within(card).getByRole("button", { name: "Yes, 1 case" }))
    await waitFor(() =>
      expect(between.recordMove).toHaveBeenCalledWith({
        fromStoreId: "s_hw", toStoreId: "s_gl", ingredientId: "i_buns", countItemId: "ci_buns", values: [1, 0],
        weekId: "c_hw_2", when: "week", source: "hint", at: "2026-12-10T12:00:00.000Z",
      }),
    )
    fireEvent.click(within(card).getByRole("button", { name: "No" }))
    await waitFor(() =>
      expect(between.dismissMoveHint).toHaveBeenCalledWith({ fromStoreId: "s_hw", toStoreId: "s_gl", ingredientId: "i_buns", weekKey: "2026-12-07" }),
    )
  })

  it("asks nothing when there is no question", () => {
    store()
    expect(text()).not.toContain("Did this move?")
  })

  it("shows a move as its own box in the opened item's sum, with a line under it and Undo", async () => {
    store()
    const btn = screen.getByRole("button", { name: /Burger buns/ })
    fireEvent.click(btn)
    const panel = document.getElementById(btn.getAttribute("aria-controls")!)!
    expect(panel.querySelector(".ip-sum__move")?.textContent).toContain("moved to Glendale")
    const lines = within(panel).getByRole("list", { name: "Moved between stores" })
    expect(lines.textContent).toContain("2 cases to Glendale · Tue, by Chris")
    fireEvent.click(within(lines).getByRole("button", { name: "Undo: 2 cases to Glendale · Tue, by Chris" }))
    await waitFor(() => expect(between.undoMove).toHaveBeenCalledWith({ moveId: "t1" }))
  })

  it("has no move button on an item with no box to enter it in", () => {
    store()
    const btn = screen.getByRole("button", { name: /Fries/ })
    fireEvent.click(btn)
    const panel = document.getElementById(btn.getAttribute("aria-controls")!)!
    expect(within(panel).queryByRole("button", { name: /Moved to another store/ })).toBeNull()
  })

  it("opens the move sheet: a store pick in its colour, a stepper per box, the sum in buns, three plain whens, then one button saying it all", async () => {
    store()
    const btn = screen.getByRole("button", { name: /Burger buns/ })
    fireEvent.click(btn)
    const panel = document.getElementById(btn.getAttribute("aria-controls")!)!
    fireEvent.click(within(panel).getByRole("button", { name: /Moved to another store/ }))
    const picks = await screen.findByRole("group", { name: "The store it went to" })
    expect(within(picks).getAllByRole("button").map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["Glendale", "true"], ["Van Nuys", "false"]])
    expect(screen.getByRole("button", { name: "Pick how many went to Glendale" })).toHaveProperty("disabled", true)
    fireEvent.click(screen.getByRole("button", { name: "One more of cases" }))
    fireEvent.click(screen.getByRole("button", { name: "One more of cases" }))
    fireEvent.click(screen.getByRole("button", { name: "One more of bags" }))
    expect(document.querySelector(".ip-mv__eq")?.textContent).toBe("= 156 buns")
    // On the latest week it starts on "Since the last inventory": that inventory already had this stock on its shelf.
    const whens = screen.getByRole("group", { name: "When it was moved" })
    expect(within(whens).getAllByRole("button").map((b) => [b.firstChild?.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["Since the last inventory", "true"],
      ["Week ending Dec 13", "false"],
      ["The week before", "false"],
    ])
    expect(document.querySelector(".ip-mv__note")?.textContent).toBe(
      "It goes in the next week each store finishes: moved out at Hollywood, came from Hollywood at Glendale. On hand and To order take it in now.",
    )
    fireEvent.click(within(whens).getByRole("button", { name: /Week ending Dec 13/ }))
    expect(document.querySelector(".ip-mv__note")?.textContent).toBe("It shows as moved at Hollywood and as came from Hollywood at Glendale, so neither reads it as missing.")
    fireEvent.click(within(whens).getByRole("button", { name: /The week before/ }))
    fireEvent.click(within(picks).getByRole("button", { name: "Van Nuys" }))
    // Van Nuys has no inventory: the note does not promise it shows there.
    expect(document.querySelector(".ip-mv__note")?.textContent).toBe("It shows as moved at Hollywood. Van Nuys has no inventory yet, so its first one will find this on the shelf.")
    const go = screen.getByRole("button", { name: /^Move 2 cases .* to Van Nuys$/ })
    fireEvent.click(go)
    await waitFor(() =>
      expect(between.recordMove).toHaveBeenCalledWith({
        fromStoreId: "s_hw", toStoreId: "s_vn", ingredientId: "i_buns", countItemId: "ci_buns", values: [2, 1],
        weekId: "c_hw_2", when: "before", source: "button",
      }),
    )
  })

  it("on an older week the sheet starts on that week", async () => {
    draw("/dashboard/count/store/s_hw", "", <StoreClient storeId="s_hw" sections={{ head: ready(px.storeHead()), week: ready({ ...px.plainWeek([moved, ...px.ROWS.slice(1)]), latest: false }) }} />)
    const btn = screen.getByRole("button", { name: /Burger buns/ })
    fireEvent.click(btn)
    fireEvent.click(within(document.getElementById(btn.getAttribute("aria-controls")!)!).getByRole("button", { name: /Moved to another store/ }))
    const whens = await screen.findByRole("group", { name: "When it was moved" })
    expect(within(whens).getByRole("button", { name: /Week ending Dec 13/ }).getAttribute("aria-pressed")).toBe("true")
  })

  it("saves a fast double tap once", async () => {
    let done: (v: { ok: true }) => void = () => {}
    between.recordMove.mockImplementation(() => new Promise((r) => (done = r)))
    store()
    const btn = screen.getByRole("button", { name: /Burger buns/ })
    fireEvent.click(btn)
    fireEvent.click(within(document.getElementById(btn.getAttribute("aria-controls")!)!).getByRole("button", { name: /Moved to another store/ }))
    await screen.findByRole("group", { name: "The store it went to" })
    fireEvent.click(screen.getByRole("button", { name: "One more of cases" }))
    const go = screen.getByRole("button", { name: /^Move 1 case to Glendale$/ })
    fireEvent.click(go)
    fireEvent.click(go)
    await waitFor(() => expect(between.recordMove).toHaveBeenCalledTimes(1))
    done({ ok: true })
  })

  it("lists a move made since the last inventory under the item, said so, with its own Undo", async () => {
    const since = [{ id: "t9", dir: "out" as const, store: px.GL, qty: 72, words: "1 case", saidAt: "2026-12-16T18:00:00Z", by: "Chris", source: "button" }]
    draw("/dashboard/count/store/s_hw", "", <StoreClient storeId="s_hw" sections={{ head: ready(px.storeHead()), week: ready(px.plainWeek([{ ...moved, since }, ...px.ROWS.slice(1)])) }} />)
    const btn = screen.getByRole("button", { name: /Burger buns/ })
    fireEvent.click(btn)
    const panel = document.getElementById(btn.getAttribute("aria-controls")!)!
    const lines = within(panel).getByRole("list", { name: "Moved between stores" })
    expect(lines.textContent).toContain("Since the last inventory: 1 case to Glendale · Wed, by Chris")
    expect(panel.textContent).toContain("Moves since the last inventory are not in this sum.")
    // Not a box in this week's sum: only the week's own move is.
    expect([...panel.querySelectorAll(".ip-sum__move")].map((m) => m.textContent)).toEqual(["−144moved to Glendale"])
    fireEvent.click(within(lines).getByRole("button", { name: "Undo: Since the last inventory: 1 case to Glendale · Wed, by Chris" }))
    await waitFor(() => expect(between.undoMove).toHaveBeenCalledWith({ moveId: "t9" }))
  })
})

describe("to order, on a store's screen", () => {
  const order = () => draw("/dashboard/count/store/s_hw", "tab=order", <StoreClient storeId="s_hw" sections={{ head: ready(px.storeHead()), week: ready(px.plainWeek()) }} />)

  it("is read only when its tab opens", () => {
    draw("/dashboard/count/store/s_hw", "", <StoreClient storeId="s_hw" sections={{ head: ready(px.storeHead()), week: ready(px.plainWeek()) }} />)
    expect(actions.openOrder).not.toHaveBeenCalled()
    expect(actions.openPastWeeks).not.toHaveBeenCalled()
  })

  it("leaves the over-ordered items off and says which", async () => {
    order()
    await waitFor(() => expect(text()).toContain("1 item tagged Over-ordered is left off this list until it runs low: Fries."))
    expect(actions.openOrder).toHaveBeenCalledWith({ storeId: "s_hw" })
    expect(screen.queryByRole("button", { name: "One more Fries" })).toBeNull()
    expect(screen.getByRole("button", { name: "One more 20 oz cups" })).toBeTruthy()
  })

  it("steps an amount and copies the most urgent vendor's order as plain text", async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    order()
    await waitFor(() => screen.getByRole("button", { name: "One less 20 oz cups" }))
    fireEvent.click(screen.getByRole("button", { name: "One less 20 oz cups" }))
    fireEvent.click(screen.getByRole("button", { name: /Copy Sysco order/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Sysco order for Hollywood\n- 40 lb Fry oil"))
    await waitFor(() => expect(text()).toContain("Copied the Sysco order."))
  })

  it("names the recipe items that are not on the inventory list", async () => {
    actions.openOrder.mockResolvedValue({ ok: true, data: { board: hollywoodOrder(), offIds: [], overNames: [], sent: [], offList: ["Forks", "Napkins"], supplies: [] } })
    order()
    await waitFor(() => expect(text()).toContain("2 items your recipes use are not on your inventory list, so check them yourself: Forks and Napkins."))
    expect(hrefOf("Add to the list")).toContain("/dashboard/count/setup")
  })

  it("keeps an order marked as sent, with the amounts on the screen, and reads the list again", async () => {
    sentActions.markOrderSent.mockResolvedValue({ ok: true })
    order()
    await waitFor(() => screen.getByRole("button", { name: "One less 20 oz cups" }))
    fireEvent.click(screen.getByRole("button", { name: "One less 20 oz cups" }))
    fireEvent.click(screen.getByRole("button", { name: "I sent the Sysco order" }))
    await waitFor(() => expect(sentActions.markOrderSent).toHaveBeenCalledWith({ storeId: "s_hw", vendor: "Sysco", lines: [{ id: "i_oil", qty: 40 }] }))
    await waitFor(() => expect(actions.openOrder).toHaveBeenCalledTimes(2))
  })

  it("shows the orders sent and what their bills have different", async () => {
    sentActions.undoOrderSent.mockResolvedValue({ ok: true })
    const view = (over: object) => ({ id: "o", storeId: "s_hw", vendor: "Sysco", state: "way", sent: "Mon, Dec 7", items: [{ id: "i_cups", name: "20 oz cups" }], bills: [], differs: [], ...over })
    actions.openOrder.mockResolvedValue({ ok: true, data: { board: hollywoodOrder(), offIds: ["i_cups"], overNames: [], offList: [], supplies: [], sent: [
      view({}),
      view({ id: "o2", vendor: "KEVIDKO", state: "billed", sent: "Tue, Dec 1", bills: [{ id: "inv9", day: "Thu, Dec 3" }], differs: ["Not on the bill: Forks."] }),
    ] } })
    order()
    await waitFor(() => expect(text()).toContain("On the way"))
    expect(text()).toContain("Not on the bill: Forks.")
    expect(hrefOf("Open the bill of Thu, Dec 3")).toContain("/dashboard/invoices/inv9")
    expect(screen.queryByRole("button", { name: "One more 20 oz cups" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Undo the Sysco order of Mon, Dec 7" }))
    await waitFor(() => expect(sentActions.undoOrderSent).toHaveBeenCalledWith({ id: "o" }))
  })

  it("drops a vendor left with nothing once the over-ordered items are off", () => {
    const hw = hollywoodOrder().stores[0]
    const ids = hw.vendors.flatMap((v) => v.rows.map((r) => r.id))
    expect(leaveOff(hw, ids).vendors).toEqual([])
    expect(leaveOff(hw, ids).lines).toBe(0)
    expect(leaveOff(hw, [])).toBe(hw)
  })
})

describe("past weeks", () => {
  const past = () => draw("/dashboard/count/store/s_hw", "tab=past", <StoreClient storeId="s_hw" sections={{ head: ready(px.storeHead()), week: ready(px.plainWeek()) }} />)

  it("lists every week newest first, who did it, what went missing, and a week with none", async () => {
    past()
    await waitFor(() => expect(document.querySelectorAll(".ip-past__row")).toHaveLength(3))
    const rows = [...document.querySelectorAll(".ip-past__row")]
    expect(rows[0].textContent).toMatch(/Dec 7 to Dec 13Finished .* by Maria · took 34 min1 missing a lot · about \$40/)
    expect(rows[1].textContent).toBe("Nov 30 to Dec 6No inventory that week")
    expect(rows[2].textContent).toContain("finished late, filed to this week")
    expect(within(rows[0] as HTMLElement).getByRole("link", { name: "See this week" }).getAttribute("href")).toBe("/dashboard/count/store/s_hw?week=c_hw_2")
    // The slot for moving an inventory to another week is there, empty, per row.
    expect(rows[0].querySelector(".ip-past__actions")?.getAttribute("data-count")).toBe("c_hw_2")
  })

  it("moves an inventory to another week, naming the week it is in by its Sunday, and reads the list again", async () => {
    moves.loadMoveWeeks.mockResolvedValue({ ok: true, weeks: [{ startDay: "2026-11-30", endDay: "2026-12-06", label: "Sun Dec 6" }] })
    moves.moveCountToWeek.mockResolvedValue({ ok: true, id: "c_hw_2", message: "Moved" })
    past()
    await waitFor(() => expect(document.querySelectorAll(".ip-past__row")).toHaveLength(3))
    expect(actions.openPastWeeks).toHaveBeenCalledTimes(1)
    fireEvent.click(within(document.querySelector(".ip-past__row") as HTMLElement).getByRole("button", { name: "Move to another week" }))
    expect(await screen.findByText("It is filed in the week ending Sun Dec 13. The numbers stay as they were counted.")).toBeTruthy()
    expect(moves.loadMoveWeeks).toHaveBeenCalledWith("c_hw_2")
    fireEvent.click(await screen.findByRole("button", { name: "Move to the week ending Sun Dec 6" }))
    await waitFor(() => expect(moves.moveCountToWeek).toHaveBeenCalledWith("c_hw_2", "2026-11-30"))
    await waitFor(() => expect(actions.openPastWeeks).toHaveBeenCalledTimes(2))
  })

  it("never says \"0 missing a lot · about $…\"", async () => {
    actions.openPastWeeks.mockResolvedValue({ ok: true, data: [{ ...px.pastWeeks()[0], tally: { missing: 0, missingALotDollars: null } }] })
    past()
    await waitFor(() => expect(document.querySelectorAll(".ip-past__row")).toHaveLength(1))
    expect(document.querySelector(".ip-past__row")?.textContent).toMatch(/0 missing a lot$|0 missing a lotSee this week/)
    expect(document.querySelector(".ip-past__row")?.textContent).not.toMatch(/about \$/)
  })

  it("opens a sheet as it was entered, read only then", async () => {
    past()
    const btn = await waitFor(() => within(document.querySelector(".ip-past__row") as HTMLElement).getByRole("button", { name: "Inventory sheet" }))
    expect(actions.openSheet).not.toHaveBeenCalled()
    fireEvent.click(btn)
    expect(btn.getAttribute("aria-expanded")).toBe("true")
    expect(actions.openSheet).toHaveBeenCalledWith({ storeId: "s_hw", countId: "c_hw_2" })
    const table = await waitFor(() => screen.getByRole("table", { name: "The inventory sheet as entered" }))
    const rows = within(table).getAllByRole("row")
    expect(rows.map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ["Item", "As entered", "Comes to", "Week before", "Change"],
      ["Burger buns", "2 cases + 4 loose buns", "100 buns", "120 buns", "▼ 20"],
      ["Lettuce", "3 heads", "—", "—", "—"],
    ])
  })
})

describe("what crew wrote they need", () => {
  const home = (rows: ReturnType<typeof px.crewSupplies>) =>
    draw("/dashboard/count", "", <HomeClient sections={{ cards: ready(px.homeCards()), supplies: ready(rows), week: ready(hx.weekBoard()) }} />)

  it("names the thing, the store, the words and who wrote them", () => {
    home(px.crewSupplies())
    expect(text()).toContain("Crew say you need")
    expect(text()).toContain("out at Van Nuys")
    expect(text()).toContain("ya no hay lechuga")
    expect(hrefOf("Lettuce")).toBe("/dashboard/count/item/i_lettuce?store=s_vn")
  })

  it("Ordered closes the alert and the row goes; a failed save brings it back and says so", async () => {
    home(px.crewSupplies())
    alerts.closeAlertRow.mockResolvedValueOnce({ ok: false, error: "not_found" })
    fireEvent.click(screen.getByRole("button", { name: "Lettuce at Van Nuys: ordered" }))
    await waitFor(() => expect(text()).toContain("That did not save"))
    expect(await screen.findByRole("link", { name: "Lettuce" })).toBeTruthy()
    alerts.closeAlertRow.mockResolvedValueOnce({ ok: true })
    fireEvent.click(screen.getByRole("button", { name: "Lettuce at Van Nuys: ordered" }))
    await waitFor(() => expect(screen.queryByRole("link", { name: "Lettuce" })).toBeNull())
    expect(alerts.closeAlertRow).toHaveBeenLastCalledWith(["al_1"], "acknowledge", "Ordered")
    expect(text()).toContain("Dish soap")
  })
})
