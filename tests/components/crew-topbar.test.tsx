// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { CrewCheckClient, T } from "@/app/checks/[code]/crew-check-client"
import type { CrewView } from "@/lib/checks/crew"

/**
 * The checklist's top bar (2026-12-03): one line with the check's name,
 * progress and time left, so the tasks get the screen. Sign out, the close
 * time, EN/ES and "Jump to" a section live in a dropdown that opens over the
 * list and closes on Escape, a tap outside, or a choice.
 */

const now = Date.now()
const item = (id: string, en: string) => ({ id, en, es: `${en} (es)`, photoRequired: false, help: null })
const view = (): CrewView => {
  const v: Omit<CrewView, "open"> = {
  store: { name: "Chris N Eddys - Glendale" },
  day: "2026-12-02",
  rows: [
    { kind: "EVENING", label: { en: "Night", es: "Noche" }, opensLabel: "4:00 pm", submitLabel: "4:00 pm – 2:00 am", status: "open", doneBy: null, doneAt: null, late: 0, autoClosed: false, tasksDone: 0, tasksTotal: 0 },
  ] as unknown as CrewView["rows"],
  active: {
    kind: "EVENING",
    day: "2026-12-02",
    label: { en: "Night", es: "Noche" },
    submitFrom: now - 3_600_000,
    dueAt: now + 3 * 3_600_000,
    closesAt: now + 3 * 3_600_000,
    canSubmit: true,
    submitFromLabel: "4:00 pm",
    dueLabel: "2:00 am",
    sections: [
      { id: "foh", en: "Front of house closing", es: "Cierre del comedor", items: [item("a", "Lock the front door"), item("b", "Turn off the TVs")] },
      { id: "kit", en: "Kitchen closing", es: "Cierre de cocina", items: [item("c", "Mop the floors")] },
    ],
    marks: [{ itemId: "a", done: true, note: null, by: "Ana", at: "10:00 pm", hasPhoto: false, markId: "m1" }],
    people: ["Ana"],
    practice: false, chat: { fresh: 0, mark: "" },
  },
  next: null,
  closedToday: false,
  practice: false,
  practiceSince: null,
  serverNow: now,
  version: "v1",
  }
  return { ...v, open: v.active ? [v.active] : [] }
}

const fetchMock = vi.fn()
const scrollIntoView = vi.fn()
beforeEach(() => {
  localStorage.clear()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith("/pin")
      ? new Response(JSON.stringify({ pass: "p1", name: "Mia Lopez", firstName: "Mia", startedAt: now }), { status: 200 })
      : new Response(JSON.stringify({ unchanged: true }), { status: 200 }),
  )
  vi.stubGlobal("fetch", fetchMock)
  Element.prototype.scrollIntoView = scrollIntoView
  scrollIntoView.mockReset()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

async function openList() {
  render(<CrewCheckClient code="glendale-abc123" initial={view()} />)
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Night/ }))
  })
  for (const d of ["1", "2", "3", "4"]) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: d }))
    })
  }
  return screen.getByRole("button", { name: T.en.menu })
}

describe("checklist top bar", () => {
  it("shows the name, progress and time left on one bar, with the menu closed", async () => {
    const menu = await openList()
    expect(menu.getAttribute("aria-expanded")).toBe("false")
    expect(screen.getByText(T.en.doneOf(1, 3))).toBeTruthy()
    expect(screen.getByRole("timer").textContent).toMatch(/left$/)
    expect(screen.queryByText(T.en.notYou)).toBeNull()
    expect(document.getElementById("ckb-menu")).toBeNull()
  })

  it("opens a menu with sign out, the close time, language and every section's count", async () => {
    const menuBtn = await openList()
    await act(async () => {
      fireEvent.click(menuBtn)
    })
    expect(menuBtn.getAttribute("aria-expanded")).toBe("true")
    const menu = document.getElementById("ckb-menu")!
    expect(menuBtn.getAttribute("aria-controls")).toBe("ckb-menu")
    expect(within(menu).getByText(T.en.hi("Mia"))).toBeTruthy()
    expect(within(menu).getByRole("button", { name: T.en.notYou })).toBeTruthy()
    expect(within(menu).getByText(/^Closes by itself at /)).toBeTruthy()
    expect(within(menu).getByText(T.en.alsoOn("Ana"))).toBeTruthy()
    const jumps = within(menu).getAllByRole("button", { name: /closing/ })
    expect(jumps.map((b) => b.textContent)).toEqual(["Front of house closing1 / 2", "Kitchen closing0 / 1"])
  })

  it("closes on Escape and gives focus back to the menu button", async () => {
    const menuBtn = await openList()
    await act(async () => {
      fireEvent.click(menuBtn)
    })
    await act(async () => {
      fireEvent.keyDown(document, { key: "Escape" })
    })
    expect(menuBtn.getAttribute("aria-expanded")).toBe("false")
    expect(document.getElementById("ckb-menu")).toBeNull()
    expect(document.activeElement).toBe(menuBtn)
  })

  it("closes on a tap outside the bar, but not on a tap inside the menu", async () => {
    const menuBtn = await openList()
    await act(async () => {
      fireEvent.click(menuBtn)
    })
    await act(async () => {
      fireEvent.pointerDown(document.getElementById("ckb-menu")!)
    })
    expect(document.getElementById("ckb-menu")).not.toBeNull()
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Mop the floors" }))
    })
    expect(document.getElementById("ckb-menu")).toBeNull()
    expect(menuBtn.getAttribute("aria-expanded")).toBe("false")
  })

  it("jumps to a section: closes the menu, opens a folded section and scrolls its heading into view", async () => {
    const menuBtn = await openList()
    const kitchen = screen.getByRole("button", { name: /^Kitchen closing/ })
    await act(async () => {
      fireEvent.click(kitchen)
    })
    expect(kitchen.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByRole("button", { name: "Mop the floors" })).toBeNull()
    await act(async () => {
      fireEvent.click(menuBtn)
    })
    await act(async () => {
      fireEvent.click(within(document.getElementById("ckb-menu")!).getByRole("button", { name: /^Kitchen closing/ }))
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })
    expect(document.getElementById("ckb-menu")).toBeNull()
    expect(kitchen.getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByRole("button", { name: "Mop the floors" })).toBeTruthy()
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById("ckb-sec-kit"))
    expect(document.activeElement).toBe(kitchen)
  })

  it("switches the list to Spanish from the menu and keeps the menu open", async () => {
    const menuBtn = await openList()
    await act(async () => {
      fireEvent.click(menuBtn)
    })
    await act(async () => {
      fireEvent.click(within(document.getElementById("ckb-menu")!).getByRole("button", { name: "ES" }))
    })
    expect(screen.getByText(T.es.doneOf(1, 3))).toBeTruthy()
    expect(screen.getByRole("button", { name: T.es.menu }).getAttribute("aria-expanded")).toBe("true")
    expect(within(document.getElementById("ckb-menu")!).getByText(T.es.jumpTo)).toBeTruthy()
    expect(localStorage.getItem("checks.lang")).toBe("es")
  })

  it("signs out from the menu", async () => {
    const menuBtn = await openList()
    await act(async () => {
      fireEvent.click(menuBtn)
    })
    await act(async () => {
      fireEvent.click(within(document.getElementById("ckb-menu")!).getByRole("button", { name: T.en.notYou }))
    })
    expect(screen.queryByRole("button", { name: T.en.menu })).toBeNull()
    expect(screen.getByRole("button", { name: /Night/ })).toBeTruthy()
  })
})
