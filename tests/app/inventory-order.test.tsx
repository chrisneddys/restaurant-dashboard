// @vitest-environment jsdom
/**
 * To order, drawn from fixture boards: every store's orders in one list, the
 * amounts changed by hand (kept across the tabs, and what is copied and marked
 * as sent), the orders sent beside their bills, and what crew asked for. The
 * amounts themselves are held to the old per-store tab in
 * `tests/lib/counter/order-page.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"

const nav = vi.hoisted(() => ({ path: "/dashboard/count/order", params: new URLSearchParams() }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => nav.params,
  useParams: () => ({}),
}))
vi.mock("@/styles/counter-inv-order.css", () => ({}))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
const sentActions = vi.hoisted(() => ({ markOrderSent: vi.fn(), undoOrderSent: vi.fn() }))
vi.mock("@/lib/counter/actions/sent-orders", () => sentActions)
const days = vi.hoisted(() => ({ saveVendorDays: vi.fn() }))
vi.mock("@/lib/counter/actions/vendor-days", () => days)
const alerts = vi.hoisted(() => ({ closeAlertRow: vi.fn() }))
vi.mock("@/lib/counter/actions/alert", () => alerts)

import { orderPageOf } from "@/lib/counter/adapters/order-page"
import type { LatestBoard } from "@/lib/counter/adapters/inventory-plain"
import { sentViews, type SentView } from "@/lib/counter/sent-orders"
import { ready } from "@/lib/counter/section-data"
import { OrderClient } from "@/app/dashboard/(counter)/count/order/order-client"
import * as hx from "./fixtures/inventory-home"
import * as px from "./fixtures/inventory-plain"

const cs = { one: "case", noun: "cases" }
const latest = (...ids: string[]) =>
  ({ list: 29, stores: [{ store: { id: "s_hw", name: "Hollywood", accent: "" }, last: { doneAt: "2026-12-07T17:41:00Z" }, week: { rows: ids.map((id) => ({ id, name: "Fries", rawName: id, hasPhoto: false, unit: cs, figs: { tag: "over", left: 12 } })) } }] }) as unknown as LatestBoard
const sentTo = (vendor: string, id: string, name: string): SentView =>
  sentViews([{ id: `o_${id}`, storeId: "s_hw", vendor, day: "2026-12-06", at: 1, leadDays: 3, leadSet: true, lines: [{ id, name, qty: 2, buy: cs, per: 1 }] }], [], "2026-12-07")[0]

type Draw = { q?: string; phone?: boolean; sent?: SentView[]; over?: string[]; offLists?: Record<string, string[]>; kind?: "mixed" | "nothing" }
function draw({ q = "", phone = false, sent = [], over = [], offLists = {}, kind = "mixed" }: Draw = {}) {
  nav.path = phone ? "/m/count/order" : "/dashboard/count/order"
  nav.params = new URLSearchParams(q)
  window.history.replaceState(null, "", `${nav.path}?${q}`)
  const page = orderPageOf({ board: hx.orderBoard(kind), latest: over.length ? latest(...over) : null, sent, offLists, supplies: px.crewSupplies() })
  return render(<OrderClient phone={phone} sections={{ page: ready(page) }} />)
}
const text = () => document.body.textContent ?? ""
const btn = (name: RegExp | string) => screen.getByRole("button", { name })
const hrefs = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))
const writeText = vi.fn(async () => {})

beforeEach(() => {
  vi.clearAllMocks()
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
})
afterEach(cleanup)

describe("to send", () => {
  it("lists every store's orders by when they go, and one store's when picked", () => {
    draw()
    expect(text()).toContain("Send today")
    expect(text()).toContain("Can wait")
    fireEvent.click(btn("Van Nuys"))
    expect(new URLSearchParams(window.location.search).get("store")).toBe("s_vn")
    expect(screen.queryByRole("button", { name: /Individual FoodService/ })).toBeNull()
  })

  it("copies the amounts on the screen, also after another tab was looked at", async () => {
    draw({ q: "store=s_hw", over: ["i_fries"] })
    fireEvent.click(btn("One less, 20 oz cups"))
    fireEvent.click(btn(/^On the way/))
    fireEvent.click(btn(/^To send/))
    fireEvent.click(btn("Copy"))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Sysco order for Hollywood\n- 40 lb Fry oil"))
    await waitFor(() => expect(text()).toContain("Copied the Sysco order."))
  })

  it("marks the order as sent with those amounts, and Undo brings it back with them", async () => {
    sentActions.markOrderSent.mockResolvedValue({ ok: true, id: "o9" })
    sentActions.undoOrderSent.mockResolvedValue({ ok: true })
    draw({ q: "store=s_hw", over: ["i_fries"] })
    fireEvent.click(btn("One less, 20 oz cups"))
    fireEvent.click(btn("I sent it"))
    await waitFor(() => expect(sentActions.markOrderSent).toHaveBeenCalledWith({ storeId: "s_hw", vendor: "Sysco", lines: [{ id: "i_oil", qty: 40 }] }))
    await waitFor(() => expect(text()).toContain("Sysco for Hollywood marked as sent"))
    expect(screen.queryByRole("button", { name: /^\S* ?Sysco/ })).toBeNull()
    fireEvent.click(btn("Undo"))
    await waitFor(() => expect(sentActions.undoOrderSent).toHaveBeenCalledWith({ id: "o9" }))
    await waitFor(() => expect(text()).toContain("is back on the list"))
    fireEvent.click(btn(/Sysco.*Hollywood/))
    fireEvent.click(btn("Copy"))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("Sysco order for Hollywood\n- 40 lb Fry oil"))
  })

  it("puts the order back and says so when it did not save", async () => {
    sentActions.markOrderSent.mockResolvedValue({ ok: false, error: "network" })
    draw({ q: "store=s_hw" })
    fireEvent.click(btn("I sent it"))
    await waitFor(() => expect(text()).toContain("That didn\u2019t save. Try again."))
    expect(btn(/Sysco.*Hollywood/)).toBeTruthy()
  })

  it("says why an item is on it when tapped", () => {
    draw({ q: "store=s_hw" })
    fireEvent.click(btn(/^20 oz cups/))
    expect(btn(/^20 oz cups/).getAttribute("aria-expanded")).toBe("true")
    expect(hrefs()).toContain("/dashboard/count?store=s_hw&item=i_cups")
  })

  it("leaves over-ordered items off and says which, and names the recipe items no inventory covers", () => {
    draw({ q: "store=s_hw", over: ["i_fries"], offLists: { s_hw: ["Forks", "Napkins"] } })
    expect(text()).toContain("1 item tagged Over-ordered is left off Hollywood\u2019s orders until it runs low: Fries.")
    expect(screen.queryByRole("button", { name: "One more, Fries" })).toBeNull()
    expect(text()).toContain("2 items your recipes use are not on your inventory list, so check them yourself: Forks and Napkins.")
    expect(hrefs()).toContain("/dashboard/count/setup")
  })

  it("saves how long a vendor takes for every store, and says what is wrong with a bad answer", async () => {
    days.saveVendorDays.mockResolvedValueOnce({ ok: false, error: "Use 0 to 30 days." }).mockResolvedValueOnce({ ok: true })
    draw({ q: "store=s_hw" })
    fireEvent.click(btn(/how long Sysco takes/))
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "4" } })
    fireEvent.click(btn("Save"))
    await waitFor(() => expect(text()).toContain("Use 0 to 30 days."))
    fireEvent.click(btn("Save"))
    await waitFor(() => expect(text()).toContain("Saved for every store"))
    expect(days.saveVendorDays).toHaveBeenLastCalledWith({ vendor: "Sysco", days: 4 })
  })

  it("never draws a store it cannot tell about as having enough", () => {
    draw({ q: "store=s_gl" })
    expect(text()).toContain("We can\u2019t be sure about Glendale yet.")
    expect(text()).toContain("Can\u2019t tell what Glendale needs yet.")
    expect(text()).not.toContain("has enough of everything")
  })

  it("says a store is covered when it is", () => {
    draw({ q: "store=s_hw", kind: "nothing" })
    expect(text()).toContain("Hollywood has enough of everything.")
  })

  it("on a phone opens the order over the list, with Back", () => {
    draw({ q: "store=s_hw", phone: true })
    expect(screen.queryByRole("button", { name: "I sent it" })).toBeNull()
    fireEvent.click(btn(/Sysco.*Hollywood/))
    expect(btn("I sent it")).toBeTruthy()
    expect(btn("Back")).toBeTruthy()
  })
})

describe("on the way", () => {
  const billed: SentView = { ...sentTo("KEVIDKO", "i_box", "6x6 boxes"), id: "o2", state: "billed", bills: [{ id: "inv9", day: "Thu Dec 3" }], differs: ["Not on the bill: Forks."] }

  it("puts what was ordered next to the bill, with the bill a tap away", () => {
    draw({ q: "tab=way&open=o2", sent: [sentTo("Sysco", "i_cups", "20 oz cups"), billed] })
    expect(text()).toContain("One bill does not match what you ordered.")
    expect(text()).toContain("Not on the bill: Forks.")
    expect(hrefs().some((h) => h?.startsWith("/dashboard/invoices/inv9"))).toBe(true)
  })

  it("undoes one marked by mistake, and its items leave the list to send while it is on the way", async () => {
    sentActions.undoOrderSent.mockResolvedValue({ ok: true })
    draw({ q: "tab=way", sent: [sentTo("Sysco", "i_cups", "20 oz cups")] })
    fireEvent.click(btn(/not sent|undo/i))
    await waitFor(() => expect(sentActions.undoOrderSent).toHaveBeenCalledWith({ id: "o_i_cups" }))
    await waitFor(() => expect(text()).toContain("Nothing on the way."))
  })
})

describe("crew asked", () => {
  it("gives the crew's own words, the store and who wrote them", () => {
    draw({ q: "tab=ask" })
    expect(text()).toContain("ya no hay lechuga")
    expect(text()).toContain("Jose R.")
    expect(text()).toContain("Van Nuys")
  })

  it("Ordered closes it and the row goes; a failed save brings it back and says so", async () => {
    alerts.closeAlertRow.mockResolvedValueOnce({ ok: false, error: "not_found" }).mockResolvedValueOnce({ ok: true })
    draw({ q: "tab=ask" })
    fireEvent.click(btn("Lettuce at Van Nuys: ordered"))
    await waitFor(() => expect(text()).toContain("That didn\u2019t save"))
    fireEvent.click(btn(/^Lettuce.*Jose/))
    fireEvent.click(btn("Lettuce at Van Nuys: ordered"))
    await waitFor(() => expect(text()).toContain("Lettuce for Van Nuys marked as ordered"))
    expect(alerts.closeAlertRow).toHaveBeenLastCalledWith(["al_1"], "acknowledge", "Ordered")
    expect(screen.queryByRole("button", { name: /^Lettuce/ })).toBeNull()
  })
})

it.each([["", {}], ["tab=way", { sent: [sentTo("Sysco", "i_cups", "20 oz cups")] }], ["tab=ask", {}], ["store=s_gl", {}], ["store=s_hw", { kind: "nothing" }]] as Array<[string, Draw]>)("says inventory, never count, and uses no long dash: %s", (q, over) => {
  const { container } = draw({ q, ...over })
  const labels = [...container.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label")).join(" ")
  const said = `${container.textContent} ${labels}`.replace(/Count inventory/g, "").replace(/discount|account/gi, "")
  expect(said).not.toMatch(/count|variance|\u2014/i)
})
