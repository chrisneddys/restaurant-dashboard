// @vitest-environment jsdom
/**
 * The count screens as a person uses them: finding an item, getting back,
 * counting a room at a time. Each test is a moment from the two hands-on
 * user tests where someone was stuck or lost a number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { COUNT_TEXT, CountFlow, SETTLE_MS, tapTooSoon } from "@/components/count-flow/count-flow"
import { requestIdFor } from "@/components/count-flow/api"
import { findItems } from "@/components/count-flow/find"
import { nextToCount, roomsOf } from "@/components/count-flow/list"
import { CONFIRM_MS } from "@/components/count-flow/confirm"
import { ITEMS, pretend, readable, type Pretend } from "./count-flow-kit"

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

  it("finds a name typed with two neighbouring letters swapped", () => {
    const names = (typed: string) => findItems(ITEMS, typed).map((r) => r.item.name)
    expect(names("lehcuga")).toEqual(["Lettuce"])
    expect(names("letutce")).toEqual(["Lettuce"])
    expect(names("syurp")).toEqual(["Coke syrup"])
    // Two slips are still not a match, and short words still have to be typed right.
    expect(names("lehcgua")).toEqual([])
    expect(names("ocke")).toEqual(["Mexican Coke", "Coke syrup"])
    expect(names("ock")).toEqual([])
  })

  it("opens Find from an item, shows what was counted, and opens the item picked", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(screen.getByText("Continue inventory"))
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
    fireEvent.click(screen.getByText("Start inventory"))
    fireEvent.click(screen.getByRole("button", { name: "Find" }))
    fireEvent.change(screen.getByLabelText("Find an item"), { target: { value: "zz" } })
    expect(screen.getByText("Nothing with that name. Check the spelling.")).toBeTruthy()
    fireEvent.click(screen.getByText("‹ Back"))
    await heading("Fries")
  })

  it("steps back to the item before, and the first item has no item before it", async () => {
    show(pretend())
    fireEvent.click(screen.getByText("Start inventory"))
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
    fireEvent.click(screen.getByText("Continue inventory"))
    await heading("Mexican Coke")
  })

  it("names the rooms in Spanish", () => {
    show(pretend(), "es")
    expect(tab(/^Congelador/).textContent).toBe("Congelador0/2")
    expect(tab(/^Refri/)).toBeTruthy()
    expect(tab(/^Bebidas/)).toBeTruthy()
  })
})

describe("an item that is already counted", () => {
  it("says what was counted and asks: found more, or start over", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    await heading("Mexican Coke")
    expect(screen.getByText("You entered:")).toBeTruthy()
    expect(screen.getByText("2 Cases · 4 Bottles")).toBeTruthy()
    // No boxes yet: nothing can be overwritten by a stray tap.
    expect(screen.queryByLabelText("Cases")).toBeNull()
    expect(screen.getByText("I found more")).toBeTruthy()
    expect(screen.getByText("Start over for this item")).toBeTruthy()
  })

  it("asks only for the extra, says the sum before saving, and saves it onto exactly what was counted", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("")
    // Add with nothing typed adds nothing.
    fireEvent.click(screen.getByText("Add it"))
    expect(screen.getByText("Enter how many more you found.")).toBeTruthy()
    expect(p.api.save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText("+ Cases"))
    expect(screen.getByText("2 Cases · 4 Bottles + 1 Case = 3 Cases · 4 Bottles")).toBeTruthy()
    fireEvent.click(screen.getByText("Add it"))
    await waitFor(() => expect(p.api.save).toHaveBeenCalledTimes(1))
    expect(p.api.save).toHaveBeenCalledWith({ countId: "count1", countItemId: "coke", values: [3, 4], was: [2, 4], requestId: expect.any(String) })
    expect(p.state.saved.coke).toEqual([3, 4])
  })

  it("adds once when Add it is tapped twice", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Bottles"))
    const add = screen.getByText("Add it")
    fireEvent.click(add)
    fireEvent.click(add)
    await waitFor(() => expect(p.state.saved.coke).toEqual([2, 5]))
    expect(p.api.save).toHaveBeenCalledTimes(1)
    // And the same request arriving twice (a retry on a bad signal) still adds once.
    const sentOnce = p.api.save.mock.calls[0][0]
    expect(await p.api.save(sentOnce)).toMatchObject({ ok: true })
    expect(p.state.saved.coke).toEqual([2, 5])
  })

  it("sends a retry under the same id, and a different add under a new one", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    p.api.save.mockRejectedValueOnce(new Error("no signal"))
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Bottles"))
    fireEvent.click(screen.getByText("Add it"))
    expect(await screen.findByText("No connection. Check your signal and try again.")).toBeTruthy()
    // The same tap again: the same request, so a first try that did land is not added twice.
    fireEvent.click(screen.getByText("Add it"))
    await waitFor(() => expect(p.api.save).toHaveBeenCalledTimes(2))
    const [first, second] = p.api.save.mock.calls.map((c) => c[0].requestId)
    expect(first).toBeTruthy()
    expect(second).toBe(first)
    expect(requestIdFor({ what: "a", id: first as string }, "b").id).not.toBe(first)
    expect(requestIdFor({ what: "a", id: "kept-id-1" }, "a").id).toBe("kept-id-1")
  })

  it("sends two taps of the same numbers under different ids once the first was answered", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Cases"))
    // Answered, with a refusal. That tap is over; the next is a new one.
    p.api.save.mockResolvedValueOnce({ ok: false, error: "Try again." })
    fireEvent.click(screen.getByText("Add it"))
    expect(await screen.findByText("Try again.")).toBeTruthy()
    fireEvent.click(screen.getByText("Add it"))
    await waitFor(() => expect(p.api.save).toHaveBeenCalledTimes(2))
    const [first, second] = p.api.save.mock.calls.map((c) => c[0])
    expect(second).toMatchObject({ values: first.values, was: first.was })
    expect(second.requestId).not.toBe(first.requestId)
  })

  it("is told when a second person found the very same amount: equal numbers are not taken for the same request", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Cases"))
    // Someone else added the same one case first.
    p.state.saved.coke = [3, 4]
    fireEvent.click(screen.getByText("Add it"))
    expect(await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")).toBeTruthy()
    expect(p.state.saved.coke).toEqual([3, 4])
    // What is there now is shown, and the choice is theirs again.
    expect(screen.getByText("3 Cases · 4 Bottles")).toBeTruthy()
    expect(screen.getByText("I found more")).toBeTruthy()
  })

  it("does not add onto a number someone else changed in between: it shows theirs and says so", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Cases"))
    p.state.saved.coke = [5, 0]
    fireEvent.click(screen.getByText("Add it"))
    expect(await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")).toBeTruthy()
    expect(p.state.saved.coke).toEqual([5, 0])
    expect(screen.getByText("5 Cases")).toBeTruthy()
  })

  it("cancels an add without saving, and starts over from the old numbers", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Cases"))
    fireEvent.click(screen.getByText("Cancel"))
    expect(screen.getByText("I found more")).toBeTruthy()
    fireEvent.click(screen.getByText("Start over for this item"))
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("2")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "1" } })
    fireEvent.click(screen.getByText("Save and next"))
    await waitFor(() => expect(p.api.save).toHaveBeenCalledWith({ countId: "count1", countItemId: "coke", values: [1, 4], was: [2, 4], requestId: expect.any(String) }))
  })
})

describe("Saved, with Undo", () => {
  const saveFries = async (cases: string) => {
    fireEvent.click(screen.getByText(/^(Start|Continue) inventory$/))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: cases } })
    fireEvent.click(screen.getByText("Save and next"))
    await heading("Potato rolls")
  }

  it("says what was saved, in words, on the next screen", async () => {
    show(pretend())
    await saveFries("20")
    expect(screen.getByRole("status").textContent).toBe("Saved Fries: 20 CasesUndo")
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy()
  })

  it("undoes a first count back to not counted, and opens the item to count again", async () => {
    const p = pretend()
    show(p)
    await saveFries("20")
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await heading("Fries")
    expect(p.api.save).toHaveBeenLastCalledWith({ countId: "count1", countItemId: "fries", values: null, was: [20, 0], requestId: expect.any(String) })
    expect(p.state.saved.fries).toBeUndefined()
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("")
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("undoes a changed count back to the number before", async () => {
    const p = pretend({ saved: { fries: [2, 0] } })
    show(p)
    fireEvent.click(tab(/^Frozen/))
    fireEvent.click(screen.getByText("Fries"))
    fireEvent.click(screen.getByText("Start over for this item"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "20" } })
    fireEvent.click(screen.getByText("Save and next"))
    await heading("Potato rolls")
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await heading("Fries")
    expect(p.state.saved.fries).toEqual([2, 0])
    expect(screen.getByText("2 Cases")).toBeTruthy()
  })

  it("sends each Undo under its own id, even when the numbers are the same as the last one", async () => {
    const p = pretend({ saved: { fries: [2, 0] } })
    show(p)
    const enterTwenty = async () => {
      fireEvent.click(screen.getByText("Start over for this item"))
      fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "20" } })
      fireEvent.click(screen.getByText("Save and next"))
      await heading("Potato rolls")
    }
    fireEvent.click(tab(/^Frozen/))
    fireEvent.click(screen.getByText("Fries"))
    await enterTwenty()
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await heading("Fries")
    expect(p.state.saved.fries).toEqual([2, 0])
    // The same again: 20, then Undo. The same item, the same numbers, a new tap.
    await enterTwenty()
    expect(p.state.saved.fries).toEqual([20, 0])
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await heading("Fries")
    const undos = p.api.save.mock.calls.map((c) => c[0]).filter((c) => c.was?.[0] === 20)
    expect(undos).toHaveLength(2)
    expect(undos[0]).toMatchObject({ countItemId: "fries", values: [2, 0], was: [20, 0] })
    expect(undos[1]).toMatchObject({ countItemId: "fries", values: [2, 0], was: [20, 0] })
    expect(undos[1].requestId).not.toBe(undos[0].requestId)
    // And it took: the phone and what is saved agree.
    expect(p.state.saved.fries).toEqual([2, 0])
    expect(screen.getByText("2 Cases")).toBeTruthy()
  })

  it("retries an Undo that got no answer under the same id, then a later Undo under a new one", async () => {
    const p = pretend({ saved: { fries: [2, 0] } })
    show(p)
    fireEvent.click(tab(/^Frozen/))
    fireEvent.click(screen.getByText("Fries"))
    fireEvent.click(screen.getByText("Start over for this item"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "20" } })
    fireEvent.click(screen.getByText("Save and next"))
    await heading("Potato rolls")
    // The answer to the first Undo is lost.
    p.api.save.mockRejectedValueOnce(new Error("no signal"))
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    expect(await screen.findByText("No connection. Check your signal and try again.")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await heading("Fries")
    const undos = p.api.save.mock.calls.map((c) => c[0]).filter((c) => c.was?.[0] === 20)
    expect(undos).toHaveLength(2)
    expect(undos[1].requestId).toBe(undos[0].requestId)
  })

  it("still offers it from the item itself after leaving the screen", async () => {
    const p = pretend()
    show(p)
    await saveFries("20")
    fireEvent.click(screen.getByRole("button", { name: "All items" }))
    fireEvent.click(await screen.findByText("Fries"))
    await heading("Fries")
    expect(screen.getByText("it was: not entered")).toBeTruthy()
    fireEvent.click(screen.getByText("Put back what it was"))
    await waitFor(() => expect(p.state.saved.fries).toBeUndefined())
      })

  it("will not undo over a number someone else has saved since", async () => {
    const p = pretend()
    show(p)
    await saveFries("20")
    p.state.saved.fries = [7, 0]
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    expect(await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")).toBeTruthy()
    expect(p.state.saved.fries).toEqual([7, 0])
  })
})

describe("leaving a typed number unsaved", () => {
  const typeOnFries = async () => {
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "3" } })
  }

  it("asks, and Save it saves and carries on to where they were going", async () => {
    const p = pretend()
    show(p)
    await typeOnFries()
    fireEvent.click(screen.getByRole("button", { name: "All items" }))
    expect(screen.getByText("You typed 3 Cases and didn't save.")).toBeTruthy()
    expect(p.api.save).not.toHaveBeenCalled()
    await readable()
    fireEvent.click(screen.getByText("Save it"))
    await waitFor(() => expect(p.state.saved.fries).toEqual([3, 0]))
    expect(await screen.findByText("1 of 6 done")).toBeTruthy()
  })

  it("throws it away only when told to", async () => {
    const p = pretend()
    show(p)
    await typeOnFries()
    fireEvent.click(screen.getByText("Skip for now"))
    await readable()
    fireEvent.click(screen.getByText("Throw it away"))
    await heading("Potato rolls")
    expect(p.api.save).not.toHaveBeenCalled()
  })

  it("takes neither answer from a tap that lands as the question appears", async () => {
    const p = pretend()
    show(p)
    await typeOnFries()
    fireEvent.click(screen.getByText("Skip for now"))
    // The second half of a double tap on Skip: the question is under the finger and unread.
    fireEvent.click(screen.getByText("Throw it away"))
    fireEvent.click(screen.getByText("Save it"))
    await act(async () => {})
    expect(screen.getByRole("heading", { name: "Fries" })).toBeTruthy()
    expect(screen.getByText("You typed 3 Cases and didn't save.")).toBeTruthy()
    expect(p.api.save).not.toHaveBeenCalled()
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("3")
  })

  it("does not ask when nothing was typed", async () => {
    show(pretend())
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.click(screen.getByRole("button", { name: "All items" }))
    expect(screen.queryByText("Save it")).toBeNull()
    expect(await screen.findByText("0 of 6 done")).toBeTruthy()
  })
})

describe("the last look before sending", () => {
  const all = { fries: [3, 2], rolls: [2, 1], beef: [2, 1.5], lettuce: [1, 0], coke: [2, 4], syrup: [3] }

  it("shows what was skipped first, then every counted item with its numbers", () => {
    const { syrup: _syrup, lettuce: _lettuce, ...some } = all
    show(pretend({ saved: some }))
    fireEvent.click(screen.getByText("Finish inventory"))
    expect(screen.getByRole("heading", { name: "Check before you send" })).toBeTruthy()
    expect(screen.getByText("2 items not done yet")).toBeTruthy()
    const rows = screen.getAllByRole("button").map((b) => b.textContent ?? "")
    const at = (text: string) => rows.findIndex((r) => r.includes(text))
    expect(screen.getByText("Not done (2). Tap to enter.")).toBeTruthy()
    expect(screen.getByText("Done (4). Tap to change.")).toBeTruthy()
    // Skipped items come before counted ones, whatever room they are in.
    expect(at("Lettuce")).toBeLessThan(at("Fries"))
    expect(at("Coke syrup")).toBeLessThan(at("Fries"))
    for (const words of ["3 Cases · 2 Bags", "2 Cases · 1 Bag", "2 Cases · 1½ Trays of patties", "2 Cases · 4 Bottles"]) {
      expect(screen.getByText(words)).toBeTruthy()
    }
  })

  it("counts a skipped item from there and comes back to the last look", async () => {
    const { syrup: _syrup, ...some } = all
    const p = pretend({ saved: some })
    show(p)
    fireEvent.click(screen.getByText("Finish inventory"))
    fireEvent.click(screen.getByText("Coke syrup"))
    await heading("Coke syrup")
    fireEvent.click(screen.getByLabelText("+ Boxes"))
    fireEvent.click(screen.getByText("Save"))
    expect(await screen.findByText("Every item is done.")).toBeTruthy()
    expect(screen.getByText("Done (6). Tap to change.")).toBeTruthy()
    expect(screen.queryByText(/Not done \(/)).toBeNull()
  })

  it("changes a counted item from there", async () => {
    const p = pretend({ saved: all })
    show(p)
    fireEvent.click(screen.getByText("Finish inventory"))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Cases"))
    fireEvent.click(screen.getByText("Add it"))
    expect(await screen.findByText("3 Cases · 4 Bottles")).toBeTruthy()
    expect(screen.getByRole("heading", { name: "Check before you send" })).toBeTruthy()
  })

  it("sends by itself when the last item is saved, with no tap on Send", async () => {
    const { syrup: _syrup, ...some } = all
    const p = pretend({ saved: some })
    show(p)
    fireEvent.click(screen.getByText("Continue inventory"))
    await heading("Coke syrup")
    fireEvent.click(screen.getByLabelText("+ Boxes"))
    fireEvent.click(screen.getByText("Save"))
    await waitFor(() => expect(p.api.finish).toHaveBeenCalledWith("count1"))
    expect(p.api.finish).toHaveBeenCalledTimes(1)
    expect(await screen.findByText("Inventory sent")).toBeTruthy()
  })

  it("sends in one tap when everything is counted, and in two when something is not", async () => {
    const p = pretend({ saved: all })
    show(p)
    fireEvent.click(screen.getByText("Finish inventory"))
    fireEvent.click(screen.getByText("Send inventory"))
    await waitFor(() => expect(p.api.finish).toHaveBeenCalledWith("count1"))
    expect(await screen.findByText("Inventory sent")).toBeTruthy()
    cleanup()

    const { syrup: _syrup, ...some } = all
    const q = pretend({ saved: some })
    show(q)
    fireEvent.click(screen.getByText("Finish inventory"))
    // The one obvious button is to count what is left.
    fireEvent.click(screen.getByText("Send it anyway"))
    expect(q.api.finish).not.toHaveBeenCalled()
    await readable()
    fireEvent.click(screen.getByText("Tap again to send without 1 item"))
    await waitFor(() => expect(q.api.finish).toHaveBeenCalledTimes(1))
  })

  it("does not send with items missing on a fast double tap: the second tap waits until the question can be read", async () => {
    const { syrup: _syrup, ...some } = all
    const p = pretend({ saved: some })
    show(p)
    fireEvent.click(screen.getByText("Finish inventory"))
    const send = screen.getByText("Send it anyway")
    // Two taps, and a third, on the same spot before anyone could read what it now says.
    fireEvent.click(send)
    fireEvent.click(send)
    fireEvent.click(screen.getByText("Tap again to send without 1 item"))
    await act(async () => {})
    expect(p.api.finish).not.toHaveBeenCalled()
    expect(p.state.sent).toBe(false)
    // It shows that it is not ready yet, then that it is.
    expect(send.className).toContain("ckn__wait")
    expect(send.getAttribute("aria-disabled")).toBe("true")
    await readable()
    expect(send.className).toContain("ckn__armed")
    expect(send.className).not.toContain("ckn__wait")
    expect(send.getAttribute("aria-disabled")).toBeNull()
    // A deliberate second tap works first time.
    fireEvent.click(send)
    await waitFor(() => expect(p.api.finish).toHaveBeenCalledTimes(1))
    expect(await screen.findByText("Inventory sent")).toBeTruthy()
  })

  it("Do the rest opens the first skipped item", async () => {
    const { lettuce: _lettuce, syrup: _syrup, ...some } = all
    show(pretend({ saved: some }))
    fireEvent.click(screen.getByText("Finish inventory"))
    fireEvent.click(screen.getByText("Do the rest"))
    await heading("Lettuce")
  })
})

describe("the Spanish page", () => {
  it("shows the Spanish name first with the English under it, and boxes in Spanish with what one holds", async () => {
    show(pretend({ saved: { fries: [3, 2] } }), "es")
    fireEvent.click(tab(/^Congelador/))
    expect(screen.getByText("Papas fritas")).toBeTruthy()
    expect(screen.getByText("Fries")).toBeTruthy()
    expect(screen.getByText("3 Cajas · 2 Bolsas")).toBeTruthy()
    fireEvent.click(screen.getByText("Pan de papa"))
    await heading("Pan de papa")
    expect(screen.getByText("Potato rolls")).toBeTruthy()
    expect(screen.getByLabelText("Cajas")).toBeTruthy()
    expect(screen.getByText("1 caja = 9 bolsas")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Volver a Papas fritas" })).toBeTruthy()
  })

  it("says what one box holds in English too", async () => {
    show(pretend())
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    expect(screen.getByText("1 case = 6 bags")).toBeTruthy()
  })
})

describe("changing a count that was sent", () => {
  const sentCount = () => pretend({ saved: { fries: [3, 2], rolls: [2, 1], coke: [2, 4] }, sent: true })
  const openRolls = async () => {
    fireEvent.click(screen.getByText("Change an item"))
    expect(await screen.findByRole("heading", { name: "Which item?" })).toBeTruthy()
    fireEvent.click(screen.getByText("Potato rolls"))
    await heading("Potato rolls")
  }

  it("offers one button on the week's count, and nothing to count", () => {
    show(sentCount())
    expect(screen.getByText("This week's inventory is in")).toBeTruthy()
    expect(screen.getByText("Change an item")).toBeTruthy()
    expect(screen.queryByText("Start inventory")).toBeNull()
    expect(screen.queryByText("Continue inventory")).toBeNull()
  })

  it("is not offered where changing is not wired", () => {
    const p = sentCount()
    const { change: _change, ...api } = p.api
    render(<CountFlow t={COUNT_TEXT.en} firstName="Ana" initial={p.view()} api={api} onSignedOut={vi.fn()} />)
    expect(screen.queryByText("Change an item")).toBeNull()
  })

  it("lists what was sent, starts from the sent numbers, and needs a reason", async () => {
    const p = sentCount()
    show(p)
    await openRolls()
    expect(screen.getByText("Sent Sun Dec 6:")).toBeTruthy()
    expect(screen.getByText("2 Cases · 1 Bag")).toBeTruthy()
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("2")
    // There is no way to count afresh or wipe it here.
    expect(screen.queryByText("None on the shelf")).toBeNull()
    expect(screen.queryByText("Skip for now")).toBeNull()

    fireEvent.click(screen.getByText("Save the change"))
    expect(screen.getByText("That is the same as what was sent.")).toBeTruthy()
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Save the change"))
    expect(screen.getByText("Tap why it is changing.")).toBeTruthy()
    expect(p.api.change).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText("Found more"))
    fireEvent.click(screen.getByText("Save the change"))
    await waitFor(() => expect(p.api.change).toHaveBeenCalledWith({ countId: "count1", countItemId: "rolls", values: [4, 1], was: [2, 1], why: "more", requestId: expect.any(String) }))
    // Never through the count's own save or finish.
    expect(p.api.save).not.toHaveBeenCalled()
    expect(p.api.finish).not.toHaveBeenCalled()
  })

  it("says what changed, before and after, and marks the item on the list", async () => {
    show(sentCount())
    await openRolls()
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Entered it wrong"))
    fireEvent.click(screen.getByText("Save the change"))
    expect(await screen.findByRole("heading", { name: "Changed" })).toBeTruthy()
    expect(screen.getByRole("status").textContent).toBe("Potato rolls2 Cases · 1 Bag4 Cases · 1 Bag")
    fireEvent.click(screen.getByText("Change another item"))
    expect(await screen.findByText("4 Cases · 1 Bag · changed")).toBeTruthy()
    fireEvent.click(screen.getByText("Done"))
    expect(screen.getByText("This week's inventory is in")).toBeTruthy()
  })

  it("keeps it as it was on Cancel, and adds an item that was skipped", async () => {
    const p = sentCount()
    show(p)
    await openRolls()
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "9" } })
    fireEvent.click(screen.getByText("Cancel, keep it as it was"))
    expect(await screen.findByRole("heading", { name: "Which item?" })).toBeTruthy()
    expect(p.api.change).not.toHaveBeenCalled()

    fireEvent.click(tab(/^Fridge/))
    fireEvent.click(screen.getByText("Lettuce"))
    fireEvent.click(screen.getByLabelText("+ Heads"))
    fireEvent.click(screen.getByText("Found more"))
    fireEvent.click(screen.getByText("Save the change"))
    await waitFor(() => expect(p.api.change).toHaveBeenCalledWith({ countId: "count1", countItemId: "lettuce", values: [0, 1], was: null, why: "more", requestId: expect.any(String) }))
  })

  it("shows what is there now when someone else changed the item first, and saves nothing of this one", async () => {
    const p = sentCount()
    show(p)
    await openRolls()
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Found more"))
    p.state.saved.rolls = [4, 1]
    fireEvent.click(screen.getByText("Save the change"))
    expect(await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")).toBeTruthy()
    expect(screen.getByText("4 Cases · 1 Bag")).toBeTruthy()
    expect(p.state.changed).toEqual([])
  })

  it("offers it straight after sending", async () => {
    const p = pretend({ saved: { fries: [3, 2], rolls: [2, 1], beef: [1, 0], lettuce: [1, 0], coke: [2, 4], syrup: [1] } })
    show(p)
    fireEvent.click(screen.getByText("Finish inventory"))
    fireEvent.click(screen.getByText("Send inventory"))
    expect(await screen.findByText("Inventory sent")).toBeTruthy()
    fireEvent.click(screen.getByText("Change an item"))
    expect(await screen.findByRole("heading", { name: "Which item?" })).toBeTruthy()
    expect(screen.queryByText("This inventory was already sent.")).toBeNull()
  })

  it("says so, and changes nothing, with no signal", async () => {
    const p = sentCount()
    p.api.refresh.mockRejectedValueOnce(new Error("offline"))
    show(p)
    fireEvent.click(screen.getByText("Change an item"))
    expect(await screen.findByText("No connection. Check your signal and try again.")).toBeTruthy()
  })
})

describe("a phone whose list is out of date", () => {
  it("does not overwrite a number someone else saved: it is told, shown theirs, and chooses", async () => {
    const p = pretend()
    show(p)
    // Phone A saves Fries 20 after this phone's list was loaded.
    p.state.saved.fries = [20, 0]
    p.state.countId = "count1"
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "1" } })
    fireEvent.click(screen.getByText("Save and next"))
    expect(await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")).toBeTruthy()
    expect(p.state.saved.fries).toEqual([20, 0])
    expect(p.api.save).toHaveBeenCalledWith({ countId: null, countItemId: "fries", values: [1, 0], was: null, requestId: expect.any(String) })
    // What is there now, and the two things he can mean.
    expect(screen.getByText("20 Cases")).toBeTruthy()
    expect(screen.getByText("I found more")).toBeTruthy()
    expect(screen.getByText("Start over for this item")).toBeTruthy()
  })

  it("says the other person's number as what the item has now, and keeps the number she typed", async () => {
    const p = pretend()
    show(p)
    p.othersSave("fries", [20, 0])
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "1" } })
    fireEvent.click(screen.getByText("Save and next"))
    await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")
    // She did not enter the 20.
    expect(screen.queryByText("You entered:")).toBeNull()
    expect(screen.getByText("It has now:").nextElementSibling?.textContent).toBe("20 Cases")
    expect(screen.getByText("You typed:").nextElementSibling?.textContent).toBe("1 Case")
    expect(screen.getByText("add to what it has now")).toBeTruthy()
    expect(screen.getByText("replace what it has now")).toBeTruthy()
    // Whichever she means, her 1 is already in the box.
    fireEvent.click(screen.getByText("Start over for this item"))
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("1")
    fireEvent.click(screen.getByRole("button", { name: "All items" }))
    await readable()
    fireEvent.click(screen.getByText("Throw it away"))
    fireEvent.click(await screen.findByText("Fries"))
    cleanup()

    const q = pretend()
    show(q)
    q.othersSave("fries", [20, 0])
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "1" } })
    fireEvent.click(screen.getByText("Save and next"))
    fireEvent.click(await screen.findByText("I found more"))
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("1")
    expect(screen.getByText("20 Cases + 1 Case = 21 Cases")).toBeTruthy()
    fireEvent.click(screen.getByText("Add it"))
    await waitFor(() => expect(q.state.saved.fries).toEqual([21, 0]))
  })
})

describe("a save whose answer was lost, then a different number", () => {
  /** The server saves it and the answer never arrives. */
  const lostAnswer = (p: Pretend) => {
    const real = p.api.save.getMockImplementation()!
    p.api.save.mockImplementationOnce(async (input) => {
      await real(input)
      throw new Error("no signal")
    })
  }

  it("saves her corrected number over her own: nobody else changed it", async () => {
    const p = pretend()
    show(p)
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "3" } })
    lostAnswer(p)
    fireEvent.click(screen.getByText("Save and next"))
    expect(await screen.findByText("No connection. Check your signal and try again.")).toBeTruthy()
    expect(p.state.saved.fries).toEqual([3, 0])
    // Before trying again she fixes the number.
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Save and next"))
    await waitFor(() => expect(p.state.saved.fries).toEqual([4, 0]))
    await heading("Potato rolls")
    expect(screen.queryByText(/Someone else/)).toBeNull()
    const [first, second] = p.api.save.mock.calls.map((c) => c[0])
    expect(first.unanswered).toBeUndefined()
    expect(second).toMatchObject({ values: [4, 0], was: null, unanswered: [first.requestId] })
    expect(second.requestId).not.toBe(first.requestId)
  })

  it("does the same for an add: the extra is added to what was there before her lost request, once", async () => {
    const p = pretend({ saved: { coke: [2, 4] } })
    show(p)
    fireEvent.click(tab(/^Drinks/))
    fireEvent.click(screen.getByText("Mexican Coke"))
    fireEvent.click(screen.getByText("I found more"))
    fireEvent.click(screen.getByLabelText("+ Cases"))
    lostAnswer(p)
    fireEvent.click(screen.getByText("Add it"))
    await screen.findByText("No connection. Check your signal and try again.")
    expect(p.state.saved.coke).toEqual([3, 4])
    // Two more, not one.
    fireEvent.click(screen.getByLabelText("+ Cases"))
    fireEvent.click(screen.getByText("Add it"))
    await waitFor(() => expect(p.state.saved.coke).toEqual([4, 4]))
  })

  it("is still refused when a different phone saved after her lost request", async () => {
    const p = pretend()
    show(p)
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "3" } })
    lostAnswer(p)
    fireEvent.click(screen.getByText("Save and next"))
    await screen.findByText("No connection. Check your signal and try again.")
    p.othersSave("fries", [9, 0])
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Save and next"))
    expect(await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")).toBeTruthy()
    expect(p.state.saved.fries).toEqual([9, 0])
  })

  it("does not name a request that was answered", async () => {
    const p = pretend()
    show(p)
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "3" } })
    p.api.save.mockResolvedValueOnce({ ok: false, error: "Try again." })
    fireEvent.click(screen.getByText("Save and next"))
    await screen.findByText("Try again.")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Save and next"))
    await waitFor(() => expect(p.api.save).toHaveBeenCalledTimes(2))
    expect(p.api.save.mock.calls[1][0].unanswered).toBeUndefined()
  })
})

describe("a tap again to confirm, tapped too fast", () => {
  it("does not save zero over a number on a double tap of None on the shelf, and does on a tap after the wait", async () => {
    const p = pretend({ saved: { rolls: [4, 0] } })
    show(p)
    fireEvent.click(tab(/^Frozen/))
    fireEvent.click(screen.getByText("Potato rolls"))
    fireEvent.click(screen.getByText("Start over for this item"))
    const none = screen.getByText("None on the shelf")
    fireEvent.click(none)
    fireEvent.click(none)
    await act(async () => {})
    expect(p.api.save).not.toHaveBeenCalled()
    expect(p.state.saved.rolls).toEqual([4, 0])
    expect(none.textContent).toBe("Tap again to save 0 for this item")
    expect(none.className).toContain("ckn__wait")
    await readable()
    expect(none.className).not.toContain("ckn__wait")
    fireEvent.click(none)
    await waitFor(() => expect(p.state.saved.rolls).toEqual([0, 0]))
  })

  it("does not save a very big number on a double tap of Save: the warning has to have been on screen", async () => {
    const p = pretend()
    show(p)
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "2500" } })
    const save = screen.getByText("Save and next")
    fireEvent.click(save)
    fireEvent.click(save)
    await act(async () => {})
    expect(p.api.save).not.toHaveBeenCalled()
    expect(screen.getByText("2500 Cases is a lot. If that's right, press Save again.")).toBeTruthy()
    expect(save.className).toContain("ckn__wait")
    await readable()
    fireEvent.click(save)
    await waitFor(() => expect(p.state.saved.fries).toEqual([2500, 0]))
  })

  it("waits long enough to read, and no longer than a person takes to tap again on purpose", () => {
    expect(CONFIRM_MS).toBeGreaterThanOrEqual(600)
    expect(CONFIRM_MS).toBeLessThanOrEqual(1000)
  })

  it("sends what it last saw and a tap id with every save: a first entry, None on the shelf, a start over, an add", async () => {
    const p = pretend({ saved: { rolls: [2, 1] } })
    show(p)
    fireEvent.click(tab(/^Frozen/))
    fireEvent.click(screen.getByText("Fries"))
    fireEvent.click(screen.getByText("None on the shelf"))
    await heading("Fries").catch(() => null)
    await waitFor(() => expect(p.api.save).toHaveBeenCalledTimes(1))
    fireEvent.click(await screen.findByRole("button", { name: "All items" }))
    fireEvent.click(tab(/^Frozen/))
    fireEvent.click(await screen.findByText("Potato rolls"))
    fireEvent.click(screen.getByText("Start over for this item"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "5" } })
    fireEvent.click(screen.getByText("Save and next"))
    await waitFor(() => expect(p.api.save).toHaveBeenCalledTimes(2))
    const sent = p.api.save.mock.calls.map((c) => c[0])
    expect(sent[0]).toMatchObject({ countItemId: "fries", values: [0, 0], was: null })
    expect(sent[1]).toMatchObject({ countItemId: "rolls", values: [5, 1], was: [2, 1] })
    for (const s of sent) expect(s.requestId).toBeTruthy()
    expect(sent[1].requestId).not.toBe(sent[0].requestId)
  })
})

describe("typing in a box", () => {
  it("picks the whole number on every tap in the box, so a new number replaces the old one", async () => {
    show(pretend())
    fireEvent.click(screen.getByText("Start inventory"))
    await heading("Fries")
    const box = screen.getByLabelText("Cases") as HTMLInputElement
    fireEvent.change(box, { target: { value: "15" } })
    box.focus()
    box.setSelectionRange(2, 2)
    // A tap on the box she is already in: no focus event, only the tap.
    fireEvent.click(box)
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 2])
  })

  it("lets go of the pinned bottom bar while a box has the keyboard, and pins it again after", async () => {
    vi.useFakeTimers()
    try {
      show(pretend())
      fireEvent.click(screen.getByText("Start inventory"))
      const foot = () => screen.getByText("Save and next").closest(".ckn__foot") as HTMLElement
      expect(foot().className).not.toMatch(/ckn__foot--flow/)
      fireEvent.focus(screen.getByLabelText("Cases"))
      expect(foot().className).toMatch(/ckn__foot--flow/)
      // Moving to the next box keeps it let go; leaving the boxes pins it again, a moment later.
      fireEvent.blur(screen.getByLabelText("Cases"))
      fireEvent.focus(screen.getByLabelText("Bags"))
      act(() => void vi.advanceTimersByTime(400))
      expect(foot().className).toMatch(/ckn__foot--flow/)
      fireEvent.blur(screen.getByLabelText("Bags"))
      expect(foot().className).toMatch(/ckn__foot--flow/)
      act(() => void vi.advanceTimersByTime(400))
      expect(foot().className).not.toMatch(/ckn__foot--flow/)
    } finally {
      vi.useRealTimers()
    }
  })

  it("brings the box being typed in into view", async () => {
    const seen: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.className)
    }
    vi.useFakeTimers()
    try {
      show(pretend())
      fireEvent.click(screen.getByText("Start inventory"))
      seen.length = 0
      const box = screen.getByLabelText("Bags") as HTMLInputElement
      box.focus()
      act(() => void vi.advanceTimersByTime(400))
      expect(seen.some((c) => c.includes("ckn__box"))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps what was entered in sight on the choice screen: its buttons are not pinned over it", () => {
    show(pretend({ saved: { fries: [3, 2] } }))
    fireEvent.click(tab(/^Frozen/))
    fireEvent.click(screen.getByText("Fries"))
    expect((screen.getByText("I found more").closest(".ckn__foot") as HTMLElement).className).toMatch(/ckn__foot--flow/)
  })
})

describe("a second tap meant for the screen before", () => {
  const on = (cls: string) => {
    const el = document.createElement("button")
    const wrap = document.createElement("div")
    wrap.className = cls
    wrap.appendChild(el)
    return el
  }

  it("is ignored for 400 ms after the screen changes, on these screens, for a real tap", () => {
    expect(SETTLE_MS).toBe(400)
    expect(tapTooSoon({ isTrusted: true, target: on("ckn") }, 1000, 1150)).toBe(true)
    expect(tapTooSoon({ isTrusted: true, target: on("ckn") }, 1000, 1399)).toBe(true)
    expect(tapTooSoon({ isTrusted: true, target: on("ckn") }, 1000, 1400)).toBe(false)
    // Not a tap elsewhere on the page, and not a script's click.
    expect(tapTooSoon({ isTrusted: true, target: on("sidebar") }, 1000, 1150)).toBe(false)
    expect(tapTooSoon({ isTrusted: false, target: on("ckn") }, 1000, 1150)).toBe(false)
  })
})

describe("the last look, laid out for a long list", () => {
  const most = Object.fromEntries(ITEMS.filter((i) => i.id !== "syrup").map((i) => [i.id, i.boxes.map(() => 1)]))

  it("puts how much is missing, what sending does and Send before either list", () => {
    show(pretend({ saved: most }))
    fireEvent.click(screen.getByText("Finish inventory"))
    const text = document.body.textContent ?? ""
    const at = (s: string) => text.indexOf(s)
    expect(at("1 item not done yet")).toBeGreaterThan(-1)
    expect(at("1 item not done yet")).toBeLessThan(at("Once it is sent"))
    expect(at("Once it is sent")).toBeLessThan(at("Send it anyway"))
    expect(at("Send it anyway")).toBeLessThan(at("Not done (1). Tap to enter."))
    expect(at("Not done (1). Tap to enter.")).toBeLessThan(at("Done (5). Tap to change."))
  })

  it("lists the first done items and shows the rest when asked", () => {
    const many = Array.from({ length: 12 }, (_, n) => ({ ...ITEMS[0], id: `x${n}`, name: `Item ${n}`, values: [1, 0] }))
    const p = pretend()
    render(<CountFlow t={COUNT_TEXT.en} firstName="Ana" initial={{ ...p.view(), countId: "count1", items: many }} api={p.api} onSignedOut={vi.fn()} />)
    fireEvent.click(screen.getByText("Finish inventory"))
    expect(screen.getByText("Item 5")).toBeTruthy()
    expect(screen.queryByText("Item 6")).toBeNull()
    fireEvent.click(screen.getByText("Show all 12"))
    expect(screen.getByText("Item 11")).toBeTruthy()
    expect(screen.queryByText("Show all 12")).toBeNull()
  })
})

describe("a refused change to a sent inventory", () => {
  it("shows what was sent and what it has now, and keeps the number he typed", async () => {
    const p = pretend({ saved: { fries: [3, 2], rolls: [2, 1] }, sent: true })
    show(p)
    fireEvent.click(screen.getByText("Change an item"))
    fireEvent.click(await screen.findByText("Potato rolls"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Found more"))
    // Someone else changes it to 5 first.
    p.state.saved.rolls = [5, 1]
    p.state.changed.push("rolls")
    p.state.asSent.rolls = [2, 1]
    fireEvent.click(screen.getByText("Save the change"))
    expect(await screen.findByText("Someone else just changed this item. This is what it has now. Yours was not saved.")).toBeTruthy()
    expect(screen.getByText("Sent Sun Dec 6:").nextElementSibling?.textContent).toBe("2 Cases · 1 Bag")
    expect(screen.getByText("It has now:").nextElementSibling?.textContent).toBe("5 Cases · 1 Bag")
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("4")
    // Saving again is his choice, and now lands on what is there.
    fireEvent.click(screen.getByText("Found more"))
    fireEvent.click(screen.getByText("Save the change"))
    await waitFor(() => expect(p.state.saved.rolls).toEqual([4, 1]))
  })
})

describe("a change to a sent inventory after its week turned over", () => {
  it("says so in her language and keeps the number she typed", async () => {
    const p = pretend({ saved: { fries: [3, 2], rolls: [2, 1] }, sent: true })
    show(p, "es")
    fireEvent.click(screen.getByText("Cambiar un artículo"))
    fireEvent.click(await screen.findByText("Pan de papa"))
    fireEvent.change(screen.getByLabelText("Cajas"), { target: { value: "9" } })
    fireEvent.click(screen.getByText("Lo anoté mal"))
    p.api.change.mockResolvedValueOnce({ ok: false, error: "This inventory can no longer be changed. A new week has started.", closed: true })
    fireEvent.click(screen.getByText("Guardar el cambio"))
    expect(await screen.findByText("Este inventario ya no se puede cambiar. Empezó una semana nueva.")).toBeTruthy()
    expect(screen.getByRole("heading", { name: "Pan de papa" })).toBeTruthy()
    expect((screen.getByLabelText("Cajas") as HTMLInputElement).value).toBe("9")
    expect(p.state.saved.rolls).toEqual([2, 1])
  })
})

describe("words on the Spanish page that used to be English", () => {
  it("says the day in Spanish and a refusal in Spanish", async () => {
    const p = pretend({ saved: { fries: [3, 2] }, sent: true })
    show(p, "es")
    expect(screen.getByText("Lo hizo Levon Gambaryan el domingo 6 de diciembre.")).toBeTruthy()
    p.api.change.mockResolvedValueOnce({ ok: false, error: "That didn't save. Try again." })
    fireEvent.click(screen.getByText("Cambiar un artículo"))
    fireEvent.click(await screen.findByText("Papas fritas"))
    expect(screen.getByText("Enviado el domingo 6 de diciembre:")).toBeTruthy()
    fireEvent.change(screen.getByLabelText("Cajas"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Encontré más"))
    fireEvent.click(screen.getByText("Guardar el cambio"))
    expect(await screen.findByText("No se guardó. Intenta otra vez.")).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/That didn't|Sun Dec/)
  })

  it("says a part-full box the same way in the summary as on the chips", () => {
    show(pretend({ saved: { beef: [1.75, 0.5] } }), "es")
    fireEvent.click(tab(/^Refri/))
    // Under one is said in the singular: "½ Charola", never "½ Charolas".
    expect(screen.getByText("1¾ Cajas · ½ Charola de carne para hamburguesa")).toBeTruthy()
  })

  it("says an amount under one in the singular under the chips too, and keeps the chip when the whole number is retyped", async () => {
    const p = pretend()
    show(p, "es")
    fireEvent.click(tab(/^Refri/))
    fireEvent.click(screen.getByText("Carne molida"))
    const trays = screen.getByLabelText("Charolas de carne para hamburguesa") as HTMLInputElement
    const half = screen.getAllByText("½")[1]
    fireEvent.click(half)
    expect(screen.getByText("Son ½ Charola de carne para hamburguesa")).toBeTruthy()
    fireEvent.change(trays, { target: { value: "2" } })
    expect(screen.getByText("Son 2½ Charolas de carne para hamburguesa")).toBeTruthy()
    // Retyped to 3: the ½ is still picked, the total says 3½, and 3½ is what is stored.
    fireEvent.change(trays, { target: { value: "3" } })
    expect(half.getAttribute("aria-pressed")).toBe("true")
    expect(screen.getByText("Son 3½ Charolas de carne para hamburguesa")).toBeTruthy()
    fireEvent.click(screen.getByText("Guardar y seguir"))
    await waitFor(() => expect(p.state.saved.beef).toEqual([0, 3.5]))
  })

  it("takes the chip off when a number is typed with its own part: screen and stored value agree", async () => {
    const p = pretend()
    show(p)
    fireEvent.click(tab(/^Fridge/))
    fireEvent.click(screen.getByText("Ground beef"))
    const half = screen.getAllByText("½")[0]
    fireEvent.click(half)
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "1.5" } })
    expect(half.getAttribute("aria-pressed")).toBe("false")
    expect(screen.queryByText(/^That is/)).toBeNull()
    fireEvent.click(screen.getByText("Save and next"))
    await waitFor(() => expect(p.state.saved.beef).toEqual([1.5, 0]))
  })
})
