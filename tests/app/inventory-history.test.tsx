// @vitest-environment jsdom
/**
 * Inventory, History, drawn from a fixture board, desk and phone: the board
 * of weeks, one inventory's card, the ones not on the board and the items.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), path: "/dashboard/count/history" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => nav.params,
  useParams: () => ({}),
}))
vi.mock("@/styles/counter-inv-history.css", () => ({}))
const actions = vi.hoisted(() => ({ openSheet: vi.fn() }))
vi.mock("@/lib/counter/actions/inventory-plain", () => actions)
const moves = vi.hoisted(() => ({ loadMoveWeeks: vi.fn(), moveCountToWeek: vi.fn() }))
vi.mock("@/lib/counter/actions/count", () => moves)
vi.mock("@/app/dashboard/(counter)/count/kit/live-inventory", () => ({ LiveInventory: ({ store }: { store: { name: string } }) => <p>live {store.name}</p> }))
vi.mock("@/app/dashboard/(counter)/count/kit/not-counted", () => ({ NotCounted: ({ store }: { store: { name: string } }) => <p>no inventory {store.name}</p> }))

import { empty, loading, ready } from "@/lib/counter/section-data"
import { HistoryClient } from "@/app/dashboard/(counter)/count/history/history-client"
import { board } from "./fixtures/inventory-history"
import * as px from "./fixtures/inventory-plain"

const OTHERS = [{ id: "sc_old", store: "Van Nuys", day: "Wed Nov 25", state: "Never finished" as const, items: 0 }]
const root = () => (nav.path.startsWith("/m") ? "/m" : "/dashboard")

function draw({ q = "", phone = false, others = OTHERS } = {}) {
  nav.path = phone ? "/m/count/history" : "/dashboard/count/history"
  nav.params = new URLSearchParams(q)
  window.history.replaceState(null, "", `${nav.path}?${q}`)
  return render(<HistoryClient phone={phone} sections={{ history: ready({ board: board(), others }) }} />)
}
const text = () => document.body.textContent ?? ""
const cell = (name: RegExp) => screen.getByRole("button", { name })
const links = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))

beforeEach(() => {
  vi.clearAllMocks()
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  actions.openSheet.mockResolvedValue({ ok: true, data: px.sheet() })
})
afterEach(cleanup)

describe("the board of weeks", () => {
  it("says how many were done, and each cell its dollars or why there are none", () => {
    draw()
    expect(text()).toContain("7of 9 inventories done in 3 weeks. Hollywood never missed one.")
    expect(cell(/^Hollywood, week ending Dec 13: \$300 missing$/).getAttribute("data-cell")).toBe("bad")
    expect(cell(/^Van Nuys, week ending Dec 13: not counted$/)).toBeTruthy()
    expect(cell(/^Glendale, week ending Dec 27: 3 of 4 items entered so far$/)).toBeTruthy()
    expect(cell(/^Hollywood, week ending Dec 27: not started$/)).toBeTruthy()
    expect(cell(/^Glendale, week ending Dec 6: the first inventory/)).toBeTruthy()
  })

  it("opens a tapped inventory beside the board, keeps it in the address, and links into This week", () => {
    draw()
    fireEvent.click(cell(/^Hollywood, week ending Dec 20/))
    expect(new URLSearchParams(window.location.search).get("at")).toBe("s_hw")
    expect(cell(/^Hollywood, week ending Dec 20/).getAttribute("aria-pressed")).toBe("true")
    expect(text()).toContain("$90missing$300week before2 of 4items add up")
    expect(text()).toContain("100 buns missing")
    expect(links()).toContain("/dashboard/count?week=2026-12-14&store=s_hw")
    expect(links()).toContain("/dashboard/count?week=2026-12-14&store=s_hw&item=i_buns")
  })

  it("shows the sheet as typed by place, read only when asked for, with its own page a tap away", async () => {
    draw({ q: "week=2026-12-14&at=s_hw" })
    expect(actions.openSheet).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "As counted" }))
    await waitFor(() => expect(text()).toContain("2 cases + 4 loose buns"))
    expect(actions.openSheet).toHaveBeenCalledWith({ storeId: "s_hw", countId: "h3" })
    expect([...document.querySelectorAll(".inv-pane .inv-hd")].map((h) => h.textContent)).toEqual(["Fridge1 item", "Dry shelf1 item"])
    expect(text()).toContain("100 buns in all. Last time 120 buns")
    expect(text()).toContain("20 buns less")
    expect(text()).toContain("Not entered last time")
    expect(links()).toContain("/dashboard/operations/inventory/counts/h3")
  })

  it("says so when the sheet does not load, and tries again", async () => {
    actions.openSheet.mockResolvedValueOnce({ ok: false, error: "This did not load. Try again." })
    draw({ q: "week=2026-12-14&at=s_hw&part=counted" })
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }))
    await waitFor(() => expect(text()).toContain("2 cases + 4 loose buns"))
  })

  it("moves an inventory to another week, naming the week it is in by its Sunday", async () => {
    moves.loadMoveWeeks.mockResolvedValue({ ok: true, weeks: [{ startDay: "2026-12-21", label: "Sun Dec 27" }] })
    moves.moveCountToWeek.mockResolvedValue({ ok: true })
    draw({ q: "week=2026-12-14&at=s_hw" })
    fireEvent.click(screen.getByRole("button", { name: "Move to another week" }))
    fireEvent.click(await screen.findByRole("button", { name: "Move to the week ending Sun Dec 27" }))
    expect(text()).toContain("It is filed in the week ending Sun Dec 20.")
    await waitFor(() => expect(moves.moveCountToWeek).toHaveBeenCalledWith("h3", "2026-12-21"))
    await waitFor(() => expect(window.location.search).toBe(""))
  })

  it("a week with none, and one being entered, open their own cards", async () => {
    draw({ q: "week=2026-12-07&at=s_vn" })
    expect(await screen.findByText("no inventory Van Nuys")).toBeTruthy()
    fireEvent.click(cell(/^Glendale, week ending Dec 27/))
    expect(await screen.findByText("live Glendale")).toBeTruthy()
  })

  it("keeps the older and unfinished ones a tap away", () => {
    draw()
    fireEvent.click(screen.getByRole("button", { name: "1 older or unfinished inventory" }))
    expect(text()).toContain("Never finished")
    expect(links()).toContain("/dashboard/operations/inventory/counts/sc_old")
    cleanup()
    draw({ others: [] })
    expect(screen.queryByRole("button", { name: /older or unfinished/ })).toBeNull()
  })
})

describe("the items that go missing", () => {
  it("ranks them, says how often, and leaves out what can't be told", () => {
    draw({ q: "tab=items" })
    expect(text()).toContain("$555of ground beef went missing in 3 weeks. It is the item to watch.")
    const rows = [...document.querySelectorAll(".cks-list .inv-r")].map((r) => r.textContent)
    expect(rows[0]).toContain("Missing a lot in 3 of 3 weeks")
    expect(rows[2]).toContain("no price yet")
    expect(text()).toContain("Soap is left out")
    expect(links()).toContain("/dashboard/ingredients/i_beef")
    expect(links()).toContain("/dashboard/count?week=2026-12-07&store=s_hw&item=i_beef")
  })

  it("narrows to one store and says a skipped week was not counted", () => {
    draw({ q: "tab=items" })
    fireEvent.click(within(screen.getByRole("group", { name: "Store" })).getByRole("button", { name: "Van Nuys" }))
    expect(text()).toContain("It is the item to watch at Van Nuys.")
    expect(screen.getByRole("img", { name: "Week ending Dec 13: Not counted" })).toBeTruthy()
    expect(new URLSearchParams(window.location.search).get("store")).toBe("s_vn")
  })
})

describe("on a phone", () => {
  it("is the board alone until an inventory is tapped, then its card over it with Back", async () => {
    draw({ phone: true })
    expect(document.querySelector("dialog")).toBeNull()
    fireEvent.click(cell(/^Hollywood, week ending Dec 20/))
    const card = document.querySelector("dialog") as HTMLElement
    expect(within(card).getByText("Hollywood, Dec 20")).toBeTruthy()
    expect(links()).toContain(`${root()}/count?week=2026-12-14&store=s_hw`)
    expect(within(card).getByRole("button", { name: "Back" })).toBeTruthy()
  })
})

it("while loading and with no stores, keeps the head", () => {
  nav.path = "/dashboard/count/history"
  nav.params = new URLSearchParams()
  const { rerender } = render(<HistoryClient sections={{ history: loading() }} />)
  expect(screen.getByText("Loading")).toBeTruthy()
  rerender(<HistoryClient sections={{ history: empty("no_stores") }} />)
  expect(screen.getByRole("heading", { name: "Inventory" })).toBeTruthy()
})
