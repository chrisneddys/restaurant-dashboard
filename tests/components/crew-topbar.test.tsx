// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { CrewCheckClient, T } from "@/app/checks/[code]/crew-check-client"
import type { CrewView } from "@/lib/checks/crew"

/**
 * The list's head (2026-12-24): the check's name, the time left and the count,
 * a tab per section, and one Next button that becomes Submit. Sign out, the
 * close time and EN/ES live in a sheet behind the avatars.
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
  window.scrollTo = vi.fn() as typeof window.scrollTo
  scrollIntoView.mockReset()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

async function openList(initial = view()) {
  render(<CrewCheckClient code="glendale-abc123" initial={initial} />)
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

async function openMenu() {
  const button = await openList()
  await act(async () => {
    fireEvent.click(button)
  })
  return { button, menu: await waitFor(() => screen.getByRole("dialog")) }
}
const click = (name: RegExp | string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }))
  })

describe("the list's head", () => {
  it("shows the name, the count and the time left, with the menu closed", async () => {
    await openList()
    expect(screen.getByRole("heading", { name: "Night" })).toBeTruthy()
    expect(screen.getByRole("status", { name: T.en.doneOf(1, 3) }).textContent).toBe("1/3")
    expect(screen.getByRole("timer").textContent).toMatch(/left$/)
    expect(screen.queryByText(T.en.notYou)).toBeNull()
  })

  it("shows one section at a time, with what is left on each tab", async () => {
    await openList()
    const foh = screen.getByRole("button", { name: T.en.sectionTab("Front of house closing", 1) })
    expect(foh.getAttribute("aria-pressed")).toBe("true")
    expect(screen.getByRole("button", { name: "Turn off the TVs" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Mop the floors" })).toBeNull()
    await click(T.en.sectionTab("Kitchen closing", 1))
    expect(screen.getByRole("button", { name: "Mop the floors" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Turn off the TVs" })).toBeNull()
  })

  it("walks the open tasks with Next, across sections, and never submits while one is open", async () => {
    await openList()
    expect(screen.queryByRole("button", { name: T.en.submitCheck("Night") })).toBeNull()
    await click(/^Next/)
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Turn off the TVs" }))
    await click(/^Next/)
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mop the floors" }))
    expect(screen.getByRole("button", { name: /^Kitchen closing/ }).getAttribute("aria-pressed")).toBe("true")
  })

  it("turns Next into Submit once everything is ticked", async () => {
    const v = view()
    for (const id of ["b", "c"]) v.active!.marks.push({ itemId: id, done: true, note: null, by: "Ana", at: "10:05 pm", hasPhoto: false, markId: id })
    await openList(v)
    expect(screen.queryByRole("button", { name: /^Next/ })).toBeNull()
    expect((screen.getByRole("button", { name: T.en.submitCheck("Night") }) as HTMLButtonElement).disabled).toBe(false)
  })

  it("shows only what is left, from every section, in the last 15 minutes", async () => {
    const v = view()
    v.active!.dueAt = v.active!.closesAt = Date.now() + 10 * 60_000
    await openList(v)
    expect(screen.getByText(T.en.closingSoon)).toBeTruthy()
    expect(screen.getByRole("button", { name: "Turn off the TVs" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Mop the floors" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /^Lock the front door/ })).toBeNull()
    // This person's own tick stays, so a slip can be undone.
    fetchMock.mockImplementation(() => new Promise(() => {}))
    await click("Mop the floors")
    expect(screen.getByRole("button", { name: /^Mop the floors/ }).getAttribute("aria-pressed")).toBe("true")
  })
})

describe("the menu", () => {
  it("holds sign out, who else is on it, the close time and the language", async () => {
    const { menu } = await openMenu()
    expect(menu.textContent).toContain(T.en.hi("Mia"))
    expect(menu.textContent).toContain(T.en.alsoOn("Ana"))
    expect(menu.textContent).toMatch(/Closes by itself at /)
    expect(within(menu).getByRole("button", { name: T.en.notYou })).toBeTruthy()
  })

  it("closes on Escape", async () => {
    const { menu } = await openMenu()
    await act(async () => {
      fireEvent.keyDown(menu, { key: "Escape" })
    })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("switches the page to Spanish and stays open", async () => {
    const { menu } = await openMenu()
    await act(async () => {
      fireEvent.click(within(menu).getByRole("button", { name: "ES" }))
    })
    expect(menu.textContent).toContain(T.es.notYou)
    expect(document.querySelector(".crw__of")!.parentElement!.getAttribute("aria-label")).toBe(T.es.doneOf(1, 3))
    expect(localStorage.getItem("checks.lang")).toBe("es")
  })

  it("signs out", async () => {
    const { menu } = await openMenu()
    await act(async () => {
      fireEvent.click(within(menu).getByRole("button", { name: T.en.notYou }))
    })
    await waitFor(() => expect(screen.queryByRole("button", { name: T.en.menu })).toBeNull())
    expect(screen.getByRole("button", { name: /Night/ })).toBeTruthy()
  })
})
