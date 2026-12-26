// @vitest-environment jsdom
/** Items & sizes, drawn: what needs a size, that nothing saves until Save, and what each other tap sends. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"

const nav = vi.hoisted(() => ({ search: new URLSearchParams() }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/dashboard/count/setup",
  useSearchParams: () => nav.search,
}))
const act = vi.hoisted(() => ({
  saveCountItemSetup: vi.fn(async () => ({ ok: true, message: "Saved. Prices, orders and inventory all use it." })),
  addCountItem: vi.fn(async () => ({ ok: true, id: "new" })), addTopSpendItems: vi.fn(async () => ({ ok: true })), removeCountItem: vi.fn(async () => ({ ok: true })),
}))
const list = vi.hoisted(() => ({ orderCountItems: vi.fn(async () => ({ ok: true })), restoreCountItem: vi.fn(async () => ({ ok: true })), setCountItemDetails: vi.fn(async () => ({ ok: true })) }))
vi.mock("@/styles/counter-inv-items.css", () => ({}))
vi.mock("@/styles/counter-checks-kit.css", () => ({}))
vi.mock("@/lib/counter/actions/count", () => act)
vi.mock("@/lib/counter/actions/count-list", () => list)

import { SetupClient } from "@/app/dashboard/(counter)/count/setup/setup-client"
import { ready } from "@/lib/counter/section-data"
import * as fx from "./fixtures/inventory-screens"

const draw = (search = "", items = true) => {
  nav.search = new URLSearchParams(search)
  window.history.replaceState(null, "", `/dashboard/count/setup${search ? `?${search}` : ""}`)
  return render(<SetupClient sections={{ setup: ready(fx.setup(items)) }} />)
}
/** The two tabs behind the first are fetched when opened. */
const pressLater = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }, { timeout: 5000 }))
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }))

beforeEach(() => {
  vi.clearAllMocks()
  window.matchMedia = ((media: string) => ({ media, matches: media.includes("min-width"), addEventListener() {}, removeEventListener() {} })) as never
})
afterEach(cleanup)

describe("Items & sizes", () => {
  it("lists the items by place in walk order and says how many need a size", () => {
    draw()
    expect(document.querySelector(".inv-big")?.textContent).toBe("2")
    expect([...document.querySelectorAll(".cks-list h3")].map((h) => h.textContent)).toEqual(["Freezer", "Fridge"])
    expect(screen.getByText("Needs a size")).toBeTruthy()
    press("1 needs a size")
    expect(document.querySelectorAll(".ini-row")).toHaveLength(1)
  })

  it("never saves a size, or makes one up, until Save is pressed", async () => {
    draw("item=ci1")
    const size = screen.getByRole("textbox", { name: "How much one chub holds" }) as HTMLInputElement
    expect(size.value).toBe("")
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(size, { target: { value: "10" } })
    expect(act.saveCountItemSetup).not.toHaveBeenCalled()
    press("Save")
    await waitFor(() => expect(act.saveCountItemSetup).toHaveBeenCalledTimes(1))
    expect(act.saveCountItemSetup).toHaveBeenCalledWith({ id: "ci1", area: "fridge", layers: [
      { label: "Cases", qty: 80, of: "lb", quarters: false }, { label: "Chubs", qty: 10, of: "lb", quarters: false },
    ] })
    await waitFor(() => expect(document.querySelector(".inv-say")?.textContent).toContain("Prices, orders and inventory all use it"))
  })

  it("refuses a unit the item cannot be turned into, before anything is sent", () => {
    draw("item=ci1")
    press("Change the boxes")
    fireEvent.change(screen.getByRole("textbox", { name: "How much one case holds" }), { target: { value: "0" } })
    expect(document.querySelector(".ini-foot")?.textContent).toContain("needs a number above 0")
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("moves an item to another place, and Undo puts it back where it stood", async () => {
    draw("item=ci1&tab=more")
    await pressLater("Dry shelf")
    await waitFor(() => expect(list.setCountItemDetails).toHaveBeenCalledWith({ id: "ci1", area: "dry" }))
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }))
    await waitFor(() => expect(list.orderCountItems).toHaveBeenCalledWith(["ci1"]))
    expect(list.setCountItemDetails).toHaveBeenLastCalledWith({ id: "ci1", area: "fridge" })
  })

  it("takes an item off the list, and Undo brings the same one back", async () => {
    draw("item=ci1&tab=more")
    await pressLater("Take it off the list")
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }))
    await waitFor(() => expect(list.restoreCountItem).toHaveBeenCalledWith("ci1"))
  })

  it("shows the crew's own words in Spanish, and says which it has none for", async () => {
    draw("item=ci1&tab=crew")
    await pressLater("Español")
    const phone = document.querySelector<HTMLElement>(".ini-phone")!
    expect(within(phone).getByText("Cajas")).toBeTruthy()
    expect(within(phone).getByText("Rollos")).toBeTruthy()
    expect(within(phone).getByText("Guardar")).toBeTruthy()
  })

  it("adds an item from everything they buy, what the recipes use first", async () => {
    draw()
    press("Add an item")
    const sheet = await screen.findByRole("dialog")
    await waitFor(() => expect([...sheet.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["In your recipes, not on the list", "Everything else you buy"]))
    fireEvent.click(within(sheet).getAllByRole("button", { name: /in 60 days/ })[0])
    fireEvent.click(within(sheet).getByRole("button", { name: "Freezer" }))
    await waitFor(() => expect(act.addCountItem).toHaveBeenCalledWith({ ingredientId: "i_fries", area: "frozen" }))
  })

  it("offers the top 15 when nothing is on the list", async () => {
    draw("", false)
    press("Start with my top 15")
    await waitFor(() => expect(act.addTopSpendItems).toHaveBeenCalledWith(15))
  })
})
