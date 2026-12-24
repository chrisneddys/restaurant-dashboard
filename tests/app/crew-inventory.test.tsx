// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CrewCount } from "@/app/checks/[code]/inventory/crew-count"
import { CREW_TEXT } from "@/app/checks/[code]/inventory/words"
import type { CrewCountApi } from "@/app/checks/[code]/inventory/count-sync"
import { HowClient } from "@/app/checks/[code]/how/how-client"
import { COUNT_TEXT, type Lang } from "@/components/count-flow/text"
import { ITEMS, pretend } from "../components/count-flow-kit"

vi.mock("@/styles/crew-inventory.css", () => ({}))
vi.mock("@/styles/crew-how.css", () => ({}))

const wait = (ms = 0) => act(() => new Promise((r) => setTimeout(r, ms)))
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole("button", { name })[0])
  await wait()
}
beforeEach(() => localStorage.clear())
afterEach(cleanup)

function open(p = pretend(), lang: Lang = "en") {
  render(<CrewCount code="gl" storeName="Glendale" lang={lang} t={COUNT_TEXT[lang]} firstName="Jose" initial={p.view()} api={p.api as unknown as CrewCountApi} onLang={vi.fn()} onSignedOut={vi.fn()} />)
  return p
}

describe("the crew phone's inventory", () => {
  it("goes item to item and sends itself after the last one", async () => {
    const p = open(pretend({ saved: Object.fromEntries(ITEMS.slice(1).filter((i) => i.id !== "coke").map((i) => [i.id, i.boxes.map(() => 1)])) }))
    await tap(/Next: Fries/)
    fireEvent.click(screen.getAllByRole("button", { name: /One more/ })[0])
    await tap("Save and next")
    expect(p.state.saved.fries).toEqual([1, 0])
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Mexican Coke")
    expect(p.state.sent).toBe(false)
    fireEvent.click(screen.getAllByRole("button", { name: /One more/ })[0])
    await tap(/^(Save and|Finish|Save)/)
    await wait(20)
    expect(p.state.sent).toBe(true)
    expect(screen.getByText("Inventory sent")).toBeTruthy()
  })

  it("adds to an item already entered with I found more", async () => {
    const p = open(pretend({ saved: { fries: [2, 0] } }))
    await tap(/^Fries/)
    await tap(/I found more/)
    fireEvent.click(screen.getAllByRole("button", { name: /One more/ })[0])
    await tap(/Add it/)
    expect(p.state.saved.fries).toEqual([3, 0])
  })

  it("says none on the shelf as zero, and skip leaves it not done", async () => {
    const p = open()
    await tap(/Next: Fries/)
    await tap(COUNT_TEXT.en.skip)
    expect(p.api.save).not.toHaveBeenCalled()
    await tap(/^None/)
    expect(p.state.saved).toEqual({ rolls: [0, 0] })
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
