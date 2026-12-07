// @vitest-environment jsdom
/**
 * The count screens as a person uses them: finding an item, getting back,
 * counting a room at a time. Each test is a moment from the two hands-on
 * user tests where someone was stuck or lost a number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { COUNT_TEXT, CountFlow } from "@/components/count-flow/count-flow"
import { findItems } from "@/components/count-flow/find"
import { nextToCount, roomsOf } from "@/components/count-flow/list"
import { ITEMS, pretend, type Pretend } from "./count-flow-kit"

const show = (p: Pretend, lang: "en" | "es" = "en") =>
  render(<CountFlow t={COUNT_TEXT[lang]} firstName="Ana" initial={p.view()} api={p.api} onSignedOut={vi.fn()} />)

const tab = (name: RegExp) => screen.getByRole("tab", { name })
const heading = (name: string) => screen.findByRole("heading", { name })

beforeEach(() => {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
})
afterEach(cleanup)

describe("finding an item and getting back", () => {
  it("finds by part of a name, in English or Spanish, whatever the capitals or accents", () => {
    const names = (typed: string) => findItems(ITEMS, typed).map((r) => r.item.name)
    expect(names("co")).toEqual(["Mexican Coke", "Coke syrup"])
    expect(names("COKE")).toEqual(["Mexican Coke", "Coke syrup"])
    expect(names("syr")).toEqual(["Coke syrup"])
    // Spanish names: "carne molida", "lechuga", "pan de papa".
    expect(names("carne")).toEqual(["Ground beef"])
    expect(names("Lechu")).toEqual(["Lettuce"])
    expect(names("papa")).toEqual(["Fries", "Potato rolls"])
    expect(names("  ")).toEqual([])
    expect(names("zzz")).toEqual([])
  })

  it("opens Find from an item, shows what was counted, and opens the item picked", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(screen.getByText("Keep counting"))
    await heading("Fries")
    fireEvent.click(screen.getByRole("button", { name: "Find" }))
    fireEvent.change(screen.getByLabelText("Find an item"), { target: { value: "co" } })
    expect(screen.getByText("2 Cases · 4 Bottles")).toBeTruthy()
    expect(screen.getByText("Coke syrup")).toBeTruthy()
    expect(screen.queryByText("Lettuce")).toBeNull()
    fireEvent.click(screen.getByText("Coke syrup"))
    await heading("Coke syrup")
  })

  it("goes back from Find to the item it was opened from", async () => {
    show(pretend())
    fireEvent.click(screen.getByText("Start counting"))
    fireEvent.click(screen.getByRole("button", { name: "Find" }))
    fireEvent.change(screen.getByLabelText("Find an item"), { target: { value: "zz" } })
    expect(screen.getByText("Nothing with that name. Check the spelling.")).toBeTruthy()
    fireEvent.click(screen.getByText("‹ Back"))
    await heading("Fries")
  })

  it("steps back to the item before, and the first item has no item before it", async () => {
    show(pretend())
    fireEvent.click(screen.getByText("Start counting"))
    await heading("Fries")
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull()
    fireEvent.click(screen.getByText("Skip for now"))
    await heading("Potato rolls")
    fireEvent.click(screen.getByRole("button", { name: "Back to Fries" }))
    await heading("Fries")
  })

  it("returns to the list on the room and the row the person was on", async () => {
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? "")
    }
    show(pretend())
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Coke syrup"))
    await heading("Coke syrup")
    scrolled.length = 0
    fireEvent.click(screen.getByRole("button", { name: "All items" }))
    expect(tab(/^Drinks/).getAttribute("aria-selected")).toBe("true")
    await waitFor(() => expect(scrolled.some((text) => text.includes("Coke syrup"))).toBe(true))
  })
})

describe("counting a room at a time", () => {
  it("adds up each room in list order", () => {
    expect(roomsOf(ITEMS, { fries: [1, 0], rolls: [0, 0], beef: [1, 0] })).toEqual([
      { area: "frozen", label: "Frozen", total: 2, done: 2 },
      { area: "fridge", label: "Refrigeration", total: 2, done: 1 },
      { area: "drinks", label: "Drinks", total: 2, done: 0 },
    ])
  })

  it("goes to the next uncounted item in the room first, then anywhere, then nowhere", () => {
    const saved = { beef: [1, 0], coke: [1, 0], syrup: [2] }
    expect(ITEMS[nextToCount(ITEMS, saved, "fridge")].name).toBe("Lettuce")
    // Drinks is finished: the first uncounted item on the whole list.
    expect(ITEMS[nextToCount(ITEMS, saved, "drinks")].name).toBe("Fries")
    expect(nextToCount(ITEMS, Object.fromEntries(ITEMS.map((i) => [i.id, [0]])), "fridge")).toBe(-1)
  })

  it("shows a tab per room with its progress, and only that room's items", () => {
    show(pretend({ saved: { fries: [3, 2], rolls: [2, 1], beef: [2, 1.5] } }))
    // It opens where there is still something to count.
    expect(tab(/^Fridge/).getAttribute("aria-selected")).toBe("true")
    expect(tab(/^Frozen/).textContent).toBe("Frozen✓ 2/2")
    expect(tab(/^Fridge/).textContent).toBe("Fridge1/2")
    expect(screen.getByText("Lettuce")).toBeTruthy()
    expect(screen.queryByText("Fries")).toBeNull()
    fireEvent.click(tab(/^Frozen/))
    expect(screen.getByText("3 Cases · 2 Bags")).toBeTruthy()
    expect(screen.queryByText("Lettuce")).toBeNull()
  })

  it("keeps counting in the room the person is standing in", async () => {
    show(pretend({ saved: { fries: [3, 2] } }))
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Keep counting"))
    await heading("Mexican Coke")
  })

  it("names the rooms in Spanish", () => {
    show(pretend(), "es")
    expect(tab(/^Congelador/).textContent).toBe("Congelador0/2")
    expect(tab(/^Refri/)).toBeTruthy()
    expect(tab(/^Bebidas/)).toBeTruthy()
  })
})
