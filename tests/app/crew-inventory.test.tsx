// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CrewCount } from "@/app/checks/[code]/inventory/crew-count"
import { CREW_TEXT } from "@/app/checks/[code]/inventory/words"
import type { CrewCountApi } from "@/app/checks/[code]/inventory/count-sync"
import { HowClient } from "@/app/checks/[code]/how/how-client"
import type { CrewCountView } from "@/lib/checks/count-view"
import { COUNT_TEXT, type Lang } from "@/components/count-flow/text"
import { ITEMS, pretend, readable } from "../components/count-flow-kit"

vi.mock("@/styles/crew-inventory.css", () => ({}))
vi.mock("@/styles/crew-how.css", () => ({}))

const wait = (ms = 0) => act(() => new Promise((r) => setTimeout(r, ms)))
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole("button", { name })[0])
  await wait()
}
beforeEach(() => localStorage.clear())
afterEach(cleanup)

function open(p = pretend(), lang: Lang = "en", alone = true) {
  render(<CrewCount code="gl" storeName="Glendale" lang={lang} t={COUNT_TEXT[lang]} firstName="Jose" initial={p.view()} api={p.api as unknown as CrewCountApi} onLang={vi.fn()} onSignedOut={vi.fn()} sendsAlone={alone} />)
  return p
}

/** A tap that came long enough after the screen changed, on the key with these exact words. */
const key = (name: string) => tap(name)
const title = () => screen.getByRole("heading", { level: 1 }).textContent
const all = (but: string[] = []) => Object.fromEntries(ITEMS.filter((i) => !but.includes(i.id)).map((i) => [i.id, i.boxes.map(() => 1)]))
const start = async () => {
  await tap(/^(Start|Continue) inventory$/)
  await tap(/^Next: /)
}

describe("the crew phone's inventory", () => {
  it("starts on whose turn it is and which store, with a way into each place", async () => {
    open(pretend({ saved: { fries: [2, 0] } }))
    expect(title()).toBe("Glendale")
    expect(screen.getByText("Jose, it’s your turn to do inventory.")).toBeTruthy()
    await tap("Fridge: 2 left")
    expect(screen.getByText("Ground beef")).toBeTruthy()
    expect(screen.queryByText("Fries")).toBeNull()
  })

  it("goes box to box and item to item on the pad, and stops at each place done", async () => {
    const p = open()
    await start()
    expect(title()).toBe("Fries")
    await key("1")
    await key("2")
    await key("Next: bags")
    await key("3")
    await key("Save")
    expect(p.state.saved.fries).toEqual([12, 3])
    expect(title()).toBe("Potato rolls")
    expect(screen.getByText("Fries: 12 cases, 3 bags")).toBeTruthy()
    await key("None left")
    expect(p.state.saved.rolls).toEqual([0, 0])
    expect(title()).toBe("Freezer done")
    await tap(/^Next: Fridge, 2 items$/)
    expect(title()).toBe("Ground beef")
  })

  it("goes round ½, ¼ and ¾ on one key, only where the owner lets them", async () => {
    const p = open()
    await tap("Fridge: 2 left")
    await tap(/^Ground beef/)
    await key("2")
    await tap("Part of one")
    await tap("Part of one")
    await key("Next: trays of patties")
    await key("Save")
    expect(p.state.saved.beef).toEqual([2.25, 0])
    // Lettuce is not entered in parts.
    expect(title()).toBe("Lettuce")
    expect(screen.queryByRole("button", { name: "Part of one" })).toBeNull()
  })

  it("has a point on the pad, with and without the parts key", async () => {
    const p = open()
    await start()
    await key("1")
    await tap("Point")
    expect(screen.getByRole("button", { name: /^Cases: 1\./ }).textContent).toBe("1.")
    for (const k of ["2", "Next: bags", "Save"]) await key(k)
    expect(p.state.saved.fries).toEqual([1.2, 0])
    await tap("All items")
    await tap(/^Fridge/)
    await tap(/^Ground beef/)
    expect(screen.getByRole("button", { name: "Part of one" })).toBeTruthy()
    for (const k of ["3", "Point", "4", "Next: trays of patties", "Save"]) await key(k)
    expect(p.state.saved.beef).toEqual([3.4, 0])
  })

  it("does not save an untouched item, and Skip leaves it not done", async () => {
    const p = open()
    await start()
    await key("Next: bags")
    await key("Save")
    expect(screen.getByRole("alert").textContent).toMatch(/None left/)
    await key("Skip")
    expect(title()).toBe("Potato rolls")
    expect(p.api.save).not.toHaveBeenCalled()
  })

  it("asks again before None left throws a typed number away", async () => {
    const p = open()
    await start()
    await key("4")
    await key("None left")
    expect(p.api.save).not.toHaveBeenCalled()
    await readable()
    await key(COUNT_TEXT.en.noneAgain)
    expect(p.state.saved.fries).toEqual([0, 0])
  })

  it("asks once about a very big number", async () => {
    const p = open()
    await start()
    for (const k of ["2", "0", "0", "Next: bags", "Save"]) await key(k)
    expect(screen.getByRole("alert").textContent).toMatch(/200 cases/)
    expect(p.api.save).not.toHaveBeenCalled()
    await readable()
    await key("Save")
    expect(p.state.saved.fries).toEqual([200, 0])
  })

  it("takes a computer's keys, and Enter moves on", async () => {
    const p = open()
    await start()
    for (const k of ["3", ".", "5", "Enter", "7", "Backspace", "4", "Enter"]) {
      fireEvent.keyDown(document.body, { key: k })
      await wait()
    }
    expect(p.state.saved.fries).toEqual([3.5, 4])
  })

  it("undoes the item before, back to not done, and opens it", async () => {
    const p = open()
    await start()
    for (const k of ["4", "Next: bags", "Save", "Undo"]) await key(k)
    expect(p.state.saved.fries).toBeUndefined()
    expect(title()).toBe("Fries")
  })

  it("asks before leaving a typed number, and saves it on the way out", async () => {
    const p = open()
    await start()
    await key("4")
    await tap("All items")
    expect(p.api.save).not.toHaveBeenCalled()
    await readable()
    await tap("Save it")
    expect(p.state.saved.fries).toEqual([4, 0])
    expect(screen.getByText("4 cases")).toBeTruthy()
  })

  it("says far from last time after the save, and never what last time was", async () => {
    const p = pretend()
    const far = vi.fn(async () => "more" as const)
    render(<CrewCount code="gl" storeName="Glendale" lang="en" t={COUNT_TEXT.en} firstName="Jose" initial={p.view()} api={{ ...(p.api as unknown as CrewCountApi), far }} onLang={vi.fn()} onSignedOut={vi.fn()} />)
    await start()
    for (const k of ["9", "Next: bags", "Save"]) await key(k)
    await wait(10)
    expect(far).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain("A lot more than last time. Is it right?")
  })

  it("offers to ask for more once an item is none left", async () => {
    const p = pretend()
    const ask = vi.fn(async () => true)
    render(<CrewCount code="gl" storeName="Glendale" lang="en" t={COUNT_TEXT.en} firstName="Jose" initial={p.view()} api={{ ...(p.api as unknown as CrewCountApi), ask }} onLang={vi.fn()} onSignedOut={vi.fn()} />)
    await start()
    await key("None left")
    await tap("Ask for more")
    expect(ask).toHaveBeenCalledWith("fries")
    expect(screen.getByRole("button", { name: "Asked" })).toBeTruthy()
  })

  it("takes a last look with everything done, and sends on one tap", async () => {
    const p = open(pretend({ saved: all(["fries"]) }))
    await start()
    for (const k of ["1", "Next: bags", "Save"]) await key(k)
    expect(title()).toBe("Check before you send")
    expect(p.state.sent).toBe(false)
    await tap("Send inventory")
    await wait(20)
    expect(p.state.sent).toBe(true)
    expect(title()).toBe("Inventory sent")
  })

  describe("sending by itself", () => {
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const atLastLook = async (p = pretend({ saved: all() }), alone = true) => {
      open(p, "en", alone)
      await tap(/^Continue inventory$/)
      await tap(/^Check and send/)
      await wait(10)
      vi.useFakeTimers()
      // The minute starts again on a touch, on this clock.
      fireEvent.pointerDown(document.body)
      return p
    }
    afterEach(() => vi.useRealTimers())

    it("goes a minute after the last touch, once the server is read again", async () => {
      const p = await atLastLook()
      const reads = p.api.refresh.mock.calls.length
      await pass(50_000)
      fireEvent.pointerDown(document.body)
      await pass(50_000)
      expect(p.state.sent).toBe(false)
      await pass(11_000)
      expect(p.api.refresh.mock.calls.length).toBeGreaterThan(reads)
      expect(p.state.sent).toBe(true)
    })

    it("does not go the moment the phone is looked away from", async () => {
      const p = await atLastLook()
      fireEvent(document, new Event("visibilitychange"))
      await pass(59_000)
      expect(p.api.finish).not.toHaveBeenCalled()
      await pass(2_000)
      expect(p.state.sent).toBe(true)
    })

    it("waits while another phone is changing it, and with one taken back sends nothing", async () => {
      const p = await atLastLook()
      p.othersSave("beef", [4, 4])
      await pass(61_000)
      expect(p.api.finish).not.toHaveBeenCalled()
      await pass(61_000)
      expect(p.state.sent).toBe(true)
      cleanup()
      vi.useRealTimers()
      const q = await atLastLook()
      delete q.state.saved.beef
      await pass(200_000)
      expect(q.api.finish).not.toHaveBeenCalled()
    })

    it("sends nothing with no signal", async () => {
      const p = await atLastLook()
      p.api.refresh.mockRejectedValue(new Error("offline"))
      await pass(200_000)
      expect(p.api.finish).not.toHaveBeenCalled()
    })

    it("goes when the page is closed, and says so if it comes back", async () => {
      const p = await atLastLook()
      fireEvent(window, new Event("pagehide"))
      expect(p.api.finish).toHaveBeenCalledTimes(1)
      fireEvent(document, new Event("visibilitychange"))
      await pass(100)
      expect(title()).toBe("Inventory sent")
    })

    it("never for the owner", async () => {
      const p = await atLastLook(undefined, false)
      expect(screen.queryByText(/sends by itself/)).toBeNull()
      fireEvent(window, new Event("pagehide"))
      await pass(200_000)
      expect(p.api.finish).not.toHaveBeenCalled()
    })
  })

  it("names what is missing, and sends without it only on a second tap", async () => {
    const p = open(pretend({ saved: all(["beef"]) }))
    await tap(/^Continue inventory$/)
    await tap("Check and send")
    expect(screen.getByText("Ground beef")).toBeTruthy()
    await tap(COUNT_TEXT.en.finishAnyway)
    await tap(COUNT_TEXT.en.finishAgain(1))
    expect(p.state.sent).toBe(false)
    await readable()
    await tap(COUNT_TEXT.en.finishAgain(1))
    await wait(20)
    expect(p.state.sent).toBe(true)
  })

  it("adds to an item already entered with I found more", async () => {
    const p = open(pretend({ saved: { fries: [2, 0] } }))
    await tap("Freezer: 1 left")
    await tap(/^Fries/)
    await tap(/I found more/)
    for (const k of ["1", "Next: bags", "Add it"]) await key(k)
    expect(p.state.saved.fries).toEqual([3, 0])
  })

  it("changes an item on a sent inventory, with a reason", async () => {
    const p = open(pretend({ saved: all(), sent: true }))
    await tap("Change an item")
    await tap(/^Fries/)
    expect(screen.queryByRole("button", { name: "5" })).toBeNull()
    await tap("Found more")
    for (const k of ["5", "Next: bags", COUNT_TEXT.en.saveChange]) await key(k)
    expect(p.api.change).toHaveBeenCalledWith(expect.objectContaining({ countItemId: "fries", values: [6, 1], was: [1, 1], why: "more" }))
  })

  it("finds an item by its Spanish name", async () => {
    open(pretend(), "es")
    await tap(/^Empezar/)
    await tap("Buscar")
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "lechu" } })
    await tap(/^Lechuga/)
    expect(title()).toBe("Lechuga")
  })

  describe("the soda syrups", () => {
    /** Coke, Sprite and Fanta in boxes, and one that also comes opened. */
    const syrups = () => {
      const p = pretend()
      const add = (v: CrewCountView): CrewCountView => {
        const one = (id: string, name: string, boxes = v.items[5].boxes) => ({ ...v.items[5], id, name, boxes, values: p.state.saved[id] ?? null })
        const two = [...v.items[5].boxes, { label: "Bags", holds: null, quarters: false }]
        return { ...v, items: [...v.items, one("sprite", "Sprite syrup"), one("fanta", "Fanta syrup"), one("pibb", "Pibb syrup", two)] }
      }
      const api = { ...(p.api as unknown as CrewCountApi), refresh: async () => add(p.view()) }
      render(<CrewCount code="gl" storeName="Glendale" lang="en" t={COUNT_TEXT.en} firstName="" initial={add(p.view())} api={api} onLang={vi.fn()} onSignedOut={vi.fn()} />)
      return p
    }
    const openThem = async () => {
      await tap("Drinks: 5 left")
      await tap(/^Syrup boxes/)
    }

    it("share a screen, each saved as its own item, and one with two sizes stands by itself", async () => {
      const p = syrups()
      await tap("Drinks: 5 left")
      expect(screen.getByText("Pibb syrup")).toBeTruthy()
      await tap(/^Syrup boxes/)
      expect(screen.queryByRole("button", { name: "One more, Pibb" })).toBeNull()
      for (const k of ["Half a box, Coke", "One more, Sprite", "One more, Fanta", "Save"]) await key(k)
      expect(p.state.saved).toMatchObject({ syrup: [0.5], sprite: [1], fanta: [1] })
    })

    it("asks by name before a row nobody touched is saved as none", async () => {
      const p = syrups()
      await openThem()
      await key("One more, Coke")
      await key("Save")
      expect(screen.getByRole("alert").textContent).toBe("Sprite and Fanta: none left? Press Save again.")
      expect(p.api.save).not.toHaveBeenCalled()
      // A 0 somebody set is an answer.
      for (const k of ["One more, Sprite", "One less, Sprite", "Save"]) await key(k)
      expect(screen.getByRole("alert").textContent).toBe("Fanta: none left? Press Save again.")
      await readable()
      await key("Save")
      expect(p.state.saved).toMatchObject({ syrup: [1], sprite: [0], fanta: [0] })
    })

    it("leaves untouched rows not done when saved on the way out", async () => {
      const p = syrups()
      await openThem()
      await key("One more, Coke")
      await tap("All items")
      await readable()
      await tap("Save it")
      expect(p.state.saved).toEqual({ syrup: [1] })
      expect(screen.getByText("1 of 3")).toBeTruthy()
    })

    it("keeps what is typed when the inventory is sent from another phone", async () => {
      const p = syrups()
      p.state.countId = "count1"
      await openThem()
      await key("One more, Coke")
      p.state.sent = true
      fireEvent(document, new Event("visibilitychange"))
      await wait(20)
      expect(screen.getByRole("group", { name: "Coke" }).querySelector("output")!.textContent).toBe("1")
      for (const k of ["One more, Sprite", "One more, Fanta", "Save"]) await key(k)
      await wait(20)
      expect(document.body.textContent).toContain("3 items on this phone were not in it")
    })
  })

  it("has every word in both languages", () => {
    expect(Object.keys(CREW_TEXT.es).sort()).toEqual(Object.keys(CREW_TEXT.en).sort())
  })
})

describe("the how-to", () => {
  const checks = [{ kind: "opening", en: "Morning", es: "Mañana", opens: "9:00 am", from: "4:30 pm", to: "5:30 pm" }]
  const how = (inventory: boolean, closedToday = false) =>
    render(<HowClient code="gl" store="Glendale" link="https://x.test/checks/gl" checks={checks} closedToday={closedToday} inventory={inventory} />)

  it("shows the store's own times and the way in", () => {
    how(false)
    expect(screen.getByText(/Submit 4:30 pm to 5:30 pm/)).toBeTruthy()
    expect(screen.getByRole("link", { name: "Open the checks" }).getAttribute("href")).toBe("/checks/gl")
    expect(screen.queryByText(/Inventory, if you do it/)).toBeNull()
  })
  it("adds the inventory step only where crew do it, and says when the store is closed", () => {
    how(true, true)
    expect(screen.getByText(/Inventory, if you do it/)).toBeTruthy()
    expect(screen.getByText(/marked closed/)).toBeTruthy()
  })
  it("is all in Spanish for a phone set to Spanish", () => {
    localStorage.setItem("checks.lang", "es")
    how(true)
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Cómo hacer las revisiones")
    expect(screen.getByText(/Enviar de 4:30 pm a 5:30 pm/)).toBeTruthy()
  })
})
