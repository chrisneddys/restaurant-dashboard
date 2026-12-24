// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { CrewCheckClient } from "@/app/checks/[code]/crew-check-client"
import type { ActiveCheck, CrewView } from "@/lib/checks/crew"

/**
 * Morning and Night can be open at once (Glendale, 2026-12-11: Morning still
 * open until 6:30 pm, Night list up from 4 pm). An unsent Morning used to
 * lock the Night card; the owner asked that either open check can be tapped.
 */

const now = Date.now()
const item = (id: string, en: string) => ({ id, en, es: null, photoRequired: false, help: null })
const check = (kind: "MORNING" | "EVENING", en: string, task: string): ActiveCheck => ({
  kind,
  day: "2026-12-11",
  label: { en, es: en },
  submitFrom: now - 3_600_000,
  dueAt: now + 3_600_000,
  closesAt: now + 3_600_000,
  canSubmit: true,
  submitFromLabel: "4:00 pm",
  dueLabel: "6:30 pm",
  sections: [{ id: `${kind}-s`, en: `${en} section`, es: null, items: [item(`${kind}-i`, task)] }],
  marks: [],
  people: [],
  practice: false, chat: { fresh: 0, mark: "" },
})
const row = (kind: string, en: string) => ({
  kind, label: { en, es: en }, opensLabel: "9:00 am", submitLabel: "", status: "open",
  doneBy: null, doneAt: null, late: 0, autoClosed: false, tasksDone: 0, tasksTotal: 0,
})
const morning = check("MORNING", "Morning", "Set up kitchen")
const night = check("EVENING", "Night", "Lock the front door")
const view: CrewView = {
  store: { name: "Chris N Eddys - Glendale" },
  day: "2026-12-11",
  rows: [row("MORNING", "Morning"), row("EVENING", "Night")] as unknown as CrewView["rows"],
  active: morning,
  open: [morning, night],
  next: null,
  closedToday: false,
  practice: false,
  practiceSince: null,
  serverNow: now,
  version: "v1",
}

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/pin")) {
      const { kind } = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ pass: "p1", name: "Mia L.", firstName: "Mia", startedAt: now, kind }), { status: 200 })
    }
    return new Response(JSON.stringify({ unchanged: true }), { status: 200 })
  })
  vi.stubGlobal("fetch", fetchMock)
  Element.prototype.scrollIntoView = vi.fn()
  window.scrollTo = vi.fn() as typeof window.scrollTo
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe("two checks open at once", () => {
  it("lets crew open Night while Morning is still open and unsent", async () => {
    render(<CrewCheckClient code="glendale-abc123" initial={view} />)
    const nightCard = screen.getByRole("button", { name: /Night/ }) as HTMLButtonElement
    const morningCard = screen.getByRole("button", { name: /Morning/ }) as HTMLButtonElement
    expect(nightCard.disabled).toBe(false)
    expect(morningCard.disabled).toBe(false)

    await act(async () => {
      fireEvent.click(nightCard)
    })
    for (const d of ["1", "2", "3", "4"]) {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: d }))
      })
    }
    const pinCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/pin"))!
    expect(JSON.parse(String(pinCall[1].body)).kind).toBe("EVENING")
    expect(screen.getByText("Lock the front door")).toBeTruthy()
    expect(screen.queryByText("Set up kitchen")).toBeNull()
  })
})
